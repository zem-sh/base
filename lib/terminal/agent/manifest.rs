//! Manifest-driven agent status rules (ported from the herdr terminal).
//!
//! Each agent can carry a TOML manifest of pattern rules evaluated against
//! the pane's recent output, current screen, OSC title and OSC 9;4 progress.
//! Rules are tried highest-priority first; the first match decides the
//! status. This replaces hardcoded marker lists where a manifest exists and
//! keeps the built-in marker heuristics as the fallback for the rest.
//!
//! Regions carve the text into windows so a footer in old scrollback can
//! never impersonate a live prompt, and so rules can scope themselves to the
//! title (`osc_title`) or progress (`osc_progress`) capture.

use std::sync::OnceLock;

use regex::Regex;
use serde::Deserialize;

use super::AgentStatus;

const CLAUDE_MANIFEST: &str = include_str!("manifests/claude.toml");
const CODEX_MANIFEST: &str = include_str!("manifests/codex.toml");

// ---------------------------------------------------------------------------
// TOML schema
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
pub struct Manifest {
    pub id: String,
    #[allow(dead_code)]
    pub version: String,
    #[allow(dead_code)]
    pub min_engine_version: Option<i64>,
    #[allow(dead_code)]
    pub updated_at: Option<String>,
    #[serde(default)]
    pub aliases: Vec<String>,
    #[serde(default)]
    pub rules: Vec<ManifestRule>,
}

#[derive(Debug, Deserialize)]
pub struct ManifestRule {
    #[allow(dead_code)]
    pub id: String,
    pub state: String,
    pub priority: i64,
    pub region: String,
    #[serde(default)]
    pub visible_idle: bool,
    #[serde(default)]
    pub visible_working: bool,
    #[serde(default)]
    pub visible_blocker: bool,
    #[serde(default)]
    pub skip_state_update: bool,
    #[serde(default)]
    pub contains: Vec<String>,
    #[serde(default)]
    pub regex: Vec<String>,
    #[serde(default)]
    pub line_regex: Vec<String>,
    #[serde(default)]
    pub any: Vec<Condition>,
    #[serde(default)]
    pub all: Vec<Condition>,
    #[serde(default)]
    pub not: Vec<Condition>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Condition {
    #[serde(default)]
    pub contains: Vec<String>,
    #[serde(default)]
    pub regex: Vec<String>,
    #[serde(default)]
    pub line_regex: Vec<String>,
    #[serde(default)]
    pub any: Vec<Condition>,
    #[serde(default)]
    pub all: Vec<Condition>,
    #[serde(default)]
    pub not: Vec<Condition>,
}

/// The outcome of evaluating a manifest for one detection tick.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ManifestMatch {
    pub status: AgentStatus,
    pub rule_id: String,
    pub visible_idle: bool,
    pub visible_working: bool,
    pub visible_blocker: bool,
    /// The matched rule only masks the screen (a transcript viewer over the
    /// prompt): keep the previous status instead of re-deriving it.
    pub skip_state_update: bool,
}

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------

/// Everything the region windows are cut from. `tail` is the recent linear
/// output, `screen` the reconstructed visible screen (herdr's
/// bottom-of-buffer text).
#[derive(Debug, Clone, Copy)]
pub struct ManifestInput<'a> {
    pub tail: &'a str,
    pub screen: &'a str,
    pub title: &'a str,
    pub progress: &'a str,
}

fn non_empty_lines(text: &str) -> Vec<&str> {
    text.lines().filter(|l| !l.trim().is_empty()).collect()
}

fn is_prompt_marker(line: &str) -> bool {
    // Claude prompts start with "❯", Codex's with "›" (herdr's shared
    // prompt-marker set).
    line.contains('❯') || line.trim_start().starts_with('›')
}

fn is_horizontal_rule(line: &str) -> bool {
    let t = line.trim();
    !t.is_empty() && t.chars().all(|c| c == '─' || c == '━' || c == '═')
}

fn prompt_box_top(line: &str) -> bool {
    let t = line.trim_start();
    t.starts_with('╭')
}

fn prompt_box_bottom(line: &str) -> bool {
    let t = line.trim_start();
    t.starts_with('╰')
}

/// Cut `screen`/`tail` down to the region window a rule applies to.
fn region_text(region: &str, input: &ManifestInput) -> String {
    if let Some(rest) = region.strip_prefix("bottom_non_empty_lines(") {
        let n: usize = rest.trim_end_matches(')').parse().unwrap_or(1);
        let lines = non_empty_lines(input.screen);
        let start = lines.len().saturating_sub(n);
        return lines[start..].join("\n");
    }
    if let Some(rest) = region.strip_prefix("top_non_empty_lines(") {
        let n: usize = rest.trim_end_matches(')').parse().unwrap_or(1);
        let lines = non_empty_lines(input.screen);
        let end = n.min(lines.len());
        return lines[..end].join("\n");
    }
    match region {
        "osc_title" => input.title.to_string(),
        "osc_progress" => input.progress.to_string(),
        "whole_recent" => input.tail.to_string(),
        "after_last_horizontal_rule" => {
            let lines: Vec<&str> = input.screen.lines().collect();
            match lines.iter().rposition(|l| is_horizontal_rule(l)) {
                Some(i) => lines[i..].join("\n"),
                None => input.screen.to_string(),
            }
        }
        "after_last_prompt_marker" => {
            let lines: Vec<&str> = input.tail.lines().collect();
            match lines.iter().rposition(|l| is_prompt_marker(l)) {
                Some(i) => lines[i..].join("\n"),
                None => input.tail.to_string(),
            }
        }
        "before_current_prompt_marker" => {
            let lines: Vec<&str> = input.tail.lines().collect();
            match lines.iter().rposition(|l| is_prompt_marker(l)) {
                Some(i) => lines[..i].join("\n"),
                None => input.tail.to_string(),
            }
        }
        "whole_recent_without_current_prompt_marker" => {
            let lines: Vec<&str> = input.tail.lines().collect();
            match lines.iter().rposition(|l| is_prompt_marker(l)) {
                Some(i) => {
                    let mut out: Vec<&str> = Vec::with_capacity(lines.len());
                    out.extend_from_slice(&lines[..i]);
                    out.extend_from_slice(&lines[i + 1..]);
                    out.join("\n")
                }
                None => input.tail.to_string(),
            }
        }
        "last_non_empty_above_prompt_box" => {
            let lines: Vec<&str> = input.screen.lines().collect();
            let box_top = lines.iter().rposition(|l| prompt_box_top(l));
            let above = match box_top {
                Some(i) => &lines[..i],
                None => &lines[..],
            };
            above
                .iter()
                .rev()
                .find(|l| !l.trim().is_empty())
                .map(|l| l.to_string())
                .unwrap_or_default()
        }
        "prompt_box_body" => {
            let lines: Vec<&str> = input.screen.lines().collect();
            match lines.iter().rposition(|l| prompt_box_top(l)) {
                Some(top) => {
                    let bottom = lines[top..].iter().position(|l| prompt_box_bottom(l));
                    let end = bottom.map(|b| top + b).unwrap_or(lines.len());
                    lines[top + 1..end].join("\n")
                }
                None => input.screen.to_string(),
            }
        }
        _ => input.tail.to_string(),
    }
}

// ---------------------------------------------------------------------------
// Condition evaluation
// ---------------------------------------------------------------------------

fn contains_all(haystack: &str, needles: &[String]) -> bool {
    let lower = haystack.to_lowercase();
    needles
        .iter()
        .all(|n| lower.contains(&n.to_lowercase()))
}

fn regex_all(haystack: &str, patterns: &[String]) -> bool {
    patterns.iter().all(|p| Regex::new(p).is_ok_and(|r| r.is_match(haystack)))
}

fn line_regex_all(haystack: &str, patterns: &[String]) -> bool {
    let lines: Vec<&str> = haystack.lines().collect();
    patterns.iter().all(|p| {
        Regex::new(p).is_ok_and(|r| lines.iter().any(|l| r.is_match(l)))
    })
}

impl Condition {
    fn matches(&self, text: &str) -> bool {
        if !contains_all(text, &self.contains)
            || !regex_all(text, &self.regex)
            || !line_regex_all(text, &self.line_regex)
        {
            return false;
        }
        // Positive gates: `any` (at least one) or `all` (every) — a rule uses
        // one of the two. An absent gate is a pass.
        let positive = if !self.any.is_empty() {
            self.any.iter().any(|c| c.matches(text))
        } else if !self.all.is_empty() {
            self.all.iter().all(|c| c.matches(text))
        } else {
            true
        };
        // `not` gates always apply on top (they were ignored by the vacuous
        // empty-`all` arm before, which let idle prompts claim blocked dialogs).
        positive && self.not.iter().all(|c| !c.matches(text))
    }
}

impl ManifestRule {
    fn matches(&self, input: &ManifestInput) -> bool {
        let text = region_text(&self.region, input);
        let cond = Condition {
            contains: self.contains.clone(),
            regex: self.regex.clone(),
            line_regex: self.line_regex.clone(),
            any: self.any.clone(),
            all: self.all.clone(),
            not: self.not.clone(),
        };
        cond.matches(&text)
    }
}

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

struct Compiled {
    manifest: Manifest,
}

fn parse_manifest(toml_text: &str) -> Option<Compiled> {
    toml::from_str::<Manifest>(toml_text)
        .map(|manifest| Compiled { manifest })
        .ok()
}

fn manifests() -> &'static Vec<Compiled> {
    static MANIFESTS: OnceLock<Vec<Compiled>> = OnceLock::new();
    MANIFESTS.get_or_init(|| {
        [CLAUDE_MANIFEST, CODEX_MANIFEST]
            .iter()
            .filter_map(|t| parse_manifest(t))
            .collect()
    })
}

/// Evaluate the manifest for `agent_id` (the mechanism's kind id, e.g.
/// "claude"). Rules are tried highest-priority first; `None` when no rule
/// matches or no manifest exists for the agent.
pub fn detect_with_manifest(agent_id: &str, input: &ManifestInput) -> Option<ManifestMatch> {
    let compiled = manifests()
        .iter()
        .find(|c| c.manifest.id == agent_id || c.manifest.aliases.iter().any(|a| a == agent_id))?;
    let mut rules: Vec<&ManifestRule> = compiled.manifest.rules.iter().collect();
    rules.sort_by(|a, b| b.priority.cmp(&a.priority));
    let rule = rules.iter().find(|r| r.matches(input))?;
    let status = match rule.state.as_str() {
        "working" => AgentStatus::Working,
        "idle" => AgentStatus::Idle,
        "blocked" => AgentStatus::Blocked,
        _ => AgentStatus::Idle,
    };
    Some(ManifestMatch {
        status,
        rule_id: rule.id.clone(),
        visible_idle: rule.visible_idle,
        visible_working: rule.visible_working,
        visible_blocker: rule.visible_blocker,
        skip_state_update: rule.skip_state_update,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn input<'a>(tail: &'a str, screen: &'a str, title: &'a str, progress: &'a str) -> ManifestInput<'a> {
        ManifestInput {
            tail,
            screen,
            title,
            progress,
        }
    }

    #[test]
    fn claude_spinner_title_is_working() {
        let m = detect_with_manifest(
            "claude",
            &input("", "", "⠋ ⚡ claude code", ""),
        )
        .expect("match");
        assert_eq!(m.status, AgentStatus::Working);
        assert_eq!(m.rule_id, "osc_title_working");
    }

    #[test]
    fn claude_half_circle_spinner_title_is_working() {
        let m = detect_with_manifest("claude", &input("", "", "◐ Working", ""))
            .expect("match");
        assert_eq!(m.status, AgentStatus::Working);
    }

    #[test]
    fn claude_permission_prompt_is_blocked() {
        let tail = "Do you want to proceed?\n❯ 1. Yes\n  2. No\nesc to cancel";
        let m = detect_with_manifest("claude", &input(tail, tail, "", ""))
            .expect("match");
        assert_eq!(m.status, AgentStatus::Blocked);
        assert!(m.visible_blocker);
    }

    #[test]
    fn claude_prompt_box_is_idle() {
        let screen = "╭──────────╮\n❯ \n╰──────────╯";
        let m = detect_with_manifest("claude", &input("", screen, "✳ claude", ""))
            .expect("match");
        assert_eq!(m.status, AgentStatus::Idle);
        assert!(m.visible_idle);
    }

    #[test]
    fn claude_esc_to_interrupt_is_working() {
        let screen = "* Building the app… (12s · esc to interrupt)";
        let m = detect_with_manifest("claude", &input("", screen, "", ""))
            .expect("match");
        assert_eq!(m.status, AgentStatus::Working);
    }

    #[test]
    fn claude_transcript_viewer_skips_state_update() {
        let screen = "Showing detailed transcript\nctrl+o to toggle\n↑↓ scroll";
        let m = detect_with_manifest("claude", &input("", screen, "", ""))
            .expect("match");
        assert!(m.skip_state_update);
    }

    #[test]
    fn claude_osc_progress_zero_is_idle() {
        let m = detect_with_manifest("claude", &input("", "", "✳ claude", "4;0;0;0"))
            .expect("match");
        assert_eq!(m.status, AgentStatus::Idle);
        assert_eq!(m.rule_id, "osc_progress_idle");
    }

    #[test]
    fn codex_action_required_title_is_blocked() {
        let m = detect_with_manifest("codex", &input("", "", "Action Required", ""))
            .expect("match");
        assert_eq!(m.status, AgentStatus::Blocked);
    }

    #[test]
    fn codex_braille_title_is_working() {
        let m = detect_with_manifest("codex", &input("", "", "⠋ codex", ""))
            .expect("match");
        assert_eq!(m.status, AgentStatus::Working);
    }

    #[test]
    fn codex_static_title_is_idle() {
        let m = detect_with_manifest("codex", &input("", "", "codex", ""))
            .expect("match");
        assert_eq!(m.status, AgentStatus::Idle);
        assert_eq!(m.rule_id, "osc_title_idle");
    }

    #[test]
    fn codex_allow_command_is_blocked() {
        let tail = "› allow command?\npress enter to confirm or esc to cancel";
        let m = detect_with_manifest("codex", &input(tail, tail, "", ""))
            .expect("match");
        assert_eq!(m.status, AgentStatus::Blocked);
        assert_eq!(m.rule_id, "live_strong_blocker");
    }

    #[test]
    fn codex_working_timer_fallback() {
        let tail = "› Reading files\n• Searching src (12s • ctrl+c to interrupt)";
        let m = detect_with_manifest("codex", &input(tail, tail, "", ""))
            .expect("match");
        assert_eq!(m.status, AgentStatus::Working);
    }

    #[test]
    fn codex_reconnect_failed_is_not_working() {
        // The timer line stays on screen after a failed reconnect; the `not`
        // gate must keep it out of the working fallback.
        let tail = "› Reading files\n• Reconnect failed — check the endpoint, then relaunch (12s)";
        let m = detect_with_manifest("codex", &input(tail, tail, "", ""))
            .expect("match");
        assert_ne!(m.status, AgentStatus::Working);
    }

    #[test]
    fn unknown_agent_has_no_manifest() {
        assert!(detect_with_manifest("gemini", &input("", "", "⠋", "")).is_none());
    }

    #[test]
    fn region_windows() {
        let screen = "line1\n───\nfooter";
        assert_eq!(
            region_text("after_last_horizontal_rule", &input("", screen, "", "")),
            "───\nfooter"
        );
        let screen = "╭────╮\n❯ hi\n╰────╯";
        assert_eq!(
            region_text("prompt_box_body", &input("", screen, "", "")),
            "❯ hi"
        );
        let screen = "above\n\n╭────╮\n❯ hi\n╰────╯";
        assert_eq!(
            region_text("last_non_empty_above_prompt_box", &input("", screen, "", "")),
            "above"
        );
        let tail = "old\n❯ first\nmid\n› latest\nafter";
        assert_eq!(
            region_text("after_last_prompt_marker", &input(tail, "", "", "")),
            "› latest\nafter"
        );
        assert_eq!(
            region_text("before_current_prompt_marker", &input(tail, "", "", "")),
            "old\n❯ first\nmid"
        );
        assert_eq!(
            region_text("whole_recent_without_current_prompt_marker", &input(tail, "", "", "")),
            "old\n❯ first\nmid\nafter"
        );
    }
}
