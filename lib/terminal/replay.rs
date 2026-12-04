//! Server-side screen model for terminal replay.
//!
//! The raw scrollback buffer (`scrollback.rs`) stores the PTY byte stream
//! verbatim. That cannot be replayed into a fresh client terminal: a TUI's
//! repaints ("cursor up N lines, redraw") only make sense against the screen
//! state the program assumed when it emitted them, and a byte tail cut at an
//! arbitrary offset replays at whatever size the client happens to have.
//! The visible symptom was wrecked pane content after a session switch, with
//! one more frozen frame accumulating on every switch.
//!
//! This module keeps a rendered model instead: a grid parser (VTE) tracking
//! the normal screen, the alternate screen, scroll region, cursor and SGR
//! attributes. On attach we serialize the model — scrollback rows + live
//! screen + cursor position — back into a plain ANSI stream the client can
//! paint in any order, at any size. TUI frames overwrite in place instead of
//! accumulating, and the serialization never contains cursor queries, so
//! replays are idempotent.
//!
//! Two properties make that true in practice:
//! - A replay starts by clearing the client's screen and saved lines, so
//!   writing it into a surface that still shows an older snapshot replaces
//!   that snapshot instead of stacking a second copy below it.
//! - Resizing the model is reversible. Clients attach at whatever size they
//!   compute before the pane has laid out, then resize to the real one; a
//!   shrink therefore holds its rows (and clips but keeps wide rows) until the
//!   size grows back, instead of committing them to scrollback as history.

use std::collections::{BTreeMap, VecDeque};

use unicode_width::UnicodeWidthChar;
use vte::Params;
use vte::Perform;

/// Upper bound on retained scrollback rows. The raw buffer stays the
/// persistence format (megabytes allowed); this cap only bounds what a replay
/// re-sends, keeping the serialized snapshot small and cheap to render.
const MAX_SCROLLBACK_ROWS: usize = 10_000;

/// Upper bound on rows held back by a height shrink. Beyond this the oldest
/// held row is committed to scrollback, so a pane that stays short cannot grow
/// the model without limit.
const MAX_HELD_ROWS: usize = 2_000;

/// Prefix of every replay. An attach can land in a surface that still holds an
/// older snapshot (a retained terminal, a reconnect that did not build a fresh
/// grid), and a snapshot written below that content stacks a frozen copy of
/// the screen on every session switch. Leave any alt screen, make the cursor
/// visible again, then clear the visible screen and its saved lines so the
/// snapshot replaces the contents instead of appending to them.
///
/// This deliberately avoids `RIS` (`ESC c`): a full reset would also drop the
/// input modes the running app enabled (bracketed paste, mouse, keypad) on a
/// client that still holds its surface. The replay re-emits the ones it tracks
/// (`TRACKED_INPUT_MODES`) so a fresh client gets them back too; anything it
/// does not track would be lost either way.
const REPLAY_RESET: &[u8] = b"\x1b[?1049l\x1b[?25h\x1b[H\x1b[2J\x1b[3J";

/// DEC private modes that only affect *input*, not the painted screen: mouse
/// reporting and its encoding, bracketed paste, focus reporting. The model
/// neither paints nor restores them, so a replay has to re-emit them — see
/// `ScreenState::write_input_modes`.
///
/// 2026 (synchronized output) is deliberately absent: replaying it would tell
/// the client a frame is still in flight when the app has long moved on.
const TRACKED_INPUT_MODES: &[u16] = &[9, 1000, 1002, 1003, 1004, 1005, 1006, 1015, 1016, 2004];

#[derive(Clone, PartialEq, Debug, Default)]
pub struct Attr {
    pub fg: Option<CellColor>,
    pub bg: Option<CellColor>,
    pub bold: bool,
    pub dim: bool,
    pub italic: bool,
    pub underline: bool,
    pub inverse: bool,
}

impl Attr {
    fn is_default(&self) -> bool {
        *self == Self::default()
    }
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum CellColor {
    /// 0-15: the 16 base ANSI colors (SGR 30-37 / 90-97).
    Named(u8),
    Indexed(u8),
    Rgb(u8, u8, u8),
}

#[derive(Clone, PartialEq, Debug)]
struct Cell {
    ch: char,
    attrs: Attr,
}

impl Cell {
    fn blank() -> Self {
        Self {
            ch: ' ',
            attrs: Attr::default(),
        }
    }
    /// Continuation cell of a double-width glyph (never printed directly).
    fn wide_tail() -> Self {
        Self {
            ch: '\0',
            attrs: Attr::default(),
        }
    }
}

type Row = Vec<Cell>;

/// Public handle: wraps the grid state and its VTE parser. Splitting the two
/// keeps the parser borrow disjoint from the state borrow while feeding.
pub struct ReplayScreen {
    state: ScreenState,
    parser: vte::Parser,
}

impl ReplayScreen {
    pub fn new(cols: u16, rows: u16) -> Self {
        Self {
            state: ScreenState::new(cols, rows),
            parser: vte::Parser::new(),
        }
    }

    /// Feed raw PTY output bytes. Cheap enough for the reader hot path.
    pub fn feed(&mut self, data: &[u8]) {
        for &byte in data {
            self.parser.advance(&mut self.state, byte);
        }
    }

    /// Track client resizes so subsequent output wraps at the right width.
    /// No reflow (like a simple terminal): content is anchored to the bottom,
    /// rows pushed off the top of a shrunken normal screen go to scrollback.
    pub fn resize(&mut self, cols: u16, rows: u16) {
        self.state.resize(cols, rows);
    }

    /// Size the model currently wraps its rows at. Persisted next to the raw
    /// scrollback so a restored model can parse those bytes at the width they
    /// were written at instead of the width the pane happens to open at.
    pub fn size(&self) -> (u16, u16) {
        (self.state.cols as u16, self.state.rows as u16)
    }

    /// Whether the live screen is the alternate screen (a full-screen TUI is
    /// in the foreground). Subscribe uses this to decide whether a reattach
    /// needs a SIGWINCH nudge so the TUI repaints.
    pub fn on_alt_screen(&self) -> bool {
        self.state.on_alt
    }

    /// Render the model back to an ANSI stream: scrollback rows, the live
    /// screen, then the cursor position. Contains no queries and no
    /// size-dependent positioning, so it is safe to replay at any client size.
    pub fn serialize_capped(&self, max_bytes: usize) -> Vec<u8> {
        self.state.serialize_capped(max_bytes)
    }

    pub fn serialize(&self) -> Vec<u8> {
        self.state.serialize()
    }
}

struct ScreenState {
    cols: usize,
    rows: usize,
    normal: Vec<Row>,
    alt: Vec<Row>,
    scrollback: VecDeque<Row>,
    /// Rows rolled off the top of the normal screen by a height shrink. They
    /// sit directly above the screen: a later grow puts them back, and real
    /// output scrolling the screen commits them to scrollback in order.
    held: VecDeque<Row>,
    on_alt: bool,
    cur_r: usize,
    cur_c: usize,
    wrap_pending: bool,
    saved_cursor: Option<(usize, usize, Attr)>,
    attrs: Attr,
    scroll_top: usize,
    scroll_bottom: usize,
    cursor_visible: bool,
    /// DECAWM (mode 7). Snapshots are painted with it off so rows wider than
    /// the client's surface clip instead of wrapping the screen downward.
    autowrap: bool,
    /// Input modes the running app enabled, from `TRACKED_INPUT_MODES`. Only
    /// ever read by the serializer, which re-emits them so a fresh client ends
    /// up in the same state the live stream left it in.
    input_modes: BTreeMap<u16, bool>,
}

impl ScreenState {
    fn new(cols: u16, rows: u16) -> Self {
        let cols = cols.max(1) as usize;
        let rows = rows.max(1) as usize;
        Self {
            cols,
            rows,
            normal: blank_grid(cols, rows),
            alt: blank_grid(cols, rows),
            scrollback: VecDeque::new(),
            held: VecDeque::new(),
            on_alt: false,
            cur_r: 0,
            cur_c: 0,
            wrap_pending: false,
            saved_cursor: None,
            attrs: Attr::default(),
            scroll_top: 0,
            scroll_bottom: rows - 1,
            cursor_visible: true,
            autowrap: true,
            input_modes: BTreeMap::new(),
        }
    }

    fn resize(&mut self, cols: u16, rows: u16) {
        let cols = cols.max(1) as usize;
        let rows = rows.max(1) as usize;
        if cols == self.cols && rows == self.rows {
            return;
        }
        let grow_by = rows.saturating_sub(self.rows);
        let cursor_row = self.cur_r;
        let overflow_normal = resize_grid(&mut self.normal, cols, rows, cursor_row);
        resize_grid(&mut self.alt, cols, rows, cursor_row);
        if !self.on_alt {
            // Rows pushed off the top by a height shrink are held, not added
            // to scrollback: a client reports the size it computes before the
            // pane has laid out, so the shrink is usually undone a moment
            // later. Committing it to history here added a frozen copy of the
            // screen on every session switch.
            for row in overflow_normal.into_iter().rev() {
                self.hold_row(row);
            }
            // Growing back reveals the held rows above the screen again.
            let mut restored = 0;
            for _ in 0..grow_by {
                let Some(row) = self.held.pop_back() else {
                    break;
                };
                self.normal.pop();
                self.normal.insert(0, row);
                restored += 1;
            }
            // Restored rows push the cursor down with the content it sits on.
            self.cur_r = (self.cur_r + restored).min(rows - 1);
        }
        self.cols = cols;
        self.rows = rows;
        self.scroll_top = 0;
        self.scroll_bottom = rows - 1;
        self.cur_r = self.cur_r.min(rows - 1);
        self.cur_c = self.cur_c.min(cols - 1);
        self.wrap_pending = false;
    }

    fn grid(&self) -> &Vec<Row> {
        if self.on_alt {
            &self.alt
        } else {
            &self.normal
        }
    }

    fn grid_mut(&mut self) -> &mut Vec<Row> {
        if self.on_alt {
            &mut self.alt
        } else {
            &mut self.normal
        }
    }

    fn blank_row_cells(&self) -> Row {
        vec![Cell::blank(); self.cols]
    }

    /// Callers pass rows bottom-up (`rev`), so pushing to the front keeps the
    /// deque ordered top-to-bottom: front is the oldest held row, back the one
    /// closest to the screen.
    fn hold_row(&mut self, row: Row) {
        self.held.push_front(row);
        while self.held.len() > MAX_HELD_ROWS {
            let Some(oldest) = self.held.pop_front() else {
                break;
            };
            self.push_scrollback(oldest);
        }
    }

    /// Commit the held rows to history. Called when real output scrolls the
    /// full screen: these rows sat directly above it, so they belong before
    /// the row that just scrolled off.
    fn flush_held(&mut self) {
        while let Some(row) = self.held.pop_front() {
            self.push_scrollback(row);
        }
    }

    fn push_scrollback(&mut self, row: Row) {
        while self.scrollback.len() >= MAX_SCROLLBACK_ROWS {
            self.scrollback.pop_front();
        }
        self.scrollback.push_back(row);
    }

    /// Scroll the active region up one line (LF / IND at the region bottom).
    fn scroll_up(&mut self) {
        let top = self.scroll_top;
        let bottom = self.scroll_bottom;
        let region_full_screen = top == 0 && bottom == self.rows - 1 && !self.on_alt;
        let blank = self.blank_row_cells();
        let removed = {
            let grid = self.grid_mut();
            let removed = grid.remove(top);
            grid.insert(bottom, blank);
            removed
        };
        if region_full_screen {
            self.flush_held();
            self.push_scrollback(removed);
        }
    }

    /// Scroll the active region down one line (RI at the region top).
    fn scroll_down(&mut self) {
        let top = self.scroll_top;
        let bottom = self.scroll_bottom;
        let blank = self.blank_row_cells();
        let grid = self.grid_mut();
        grid.remove(bottom);
        grid.insert(top, blank);
    }

    /// LF / IND: advance the cursor, scrolling the region at its bottom.
    fn index(&mut self) {
        self.wrap_pending = false;
        if self.cur_r == self.scroll_bottom {
            self.scroll_up();
        } else if self.cur_r + 1 < self.rows {
            self.cur_r += 1;
        }
    }

    fn reverse_index(&mut self) {
        self.wrap_pending = false;
        if self.cur_r == self.scroll_top {
            self.scroll_down();
        } else {
            self.cur_r = self.cur_r.saturating_sub(1);
        }
    }

    fn move_to(&mut self, row: usize, col: usize) {
        self.cur_r = row.min(self.rows - 1);
        self.cur_c = col.min(self.cols - 1);
        self.wrap_pending = false;
    }

    /// A row can be wider than the visible grid after a width shrink: cells
    /// past `cols` are a hidden tail that a later grow restores, so shrinking
    /// never destroys content. Writing to the row invalidates that tail, so
    /// drop it first — a grow would otherwise put stale cells back next to
    /// newly drawn ones.
    fn drop_hidden_tail(row: &mut Row, cols: usize) {
        if row.len() > cols {
            row.truncate(cols);
        }
    }

    fn put_char(&mut self, ch: char) {
        let width = ch.width().unwrap_or(0);
        if width == 0 {
            return; // combining marks attach to the previous cell; drop them
        }
        if self.wrap_pending {
            self.cur_c = 0;
            self.index();
        }
        if self.autowrap && width == 2 && self.cur_c + 1 >= self.cols {
            // Wide char does not fit in the last column: wrap first.
            self.cur_c = 0;
            self.index();
        }
        let cols = self.cols;
        let attrs = self.attrs.clone();
        let mut advance = width;
        let mut set_wrap = false;
        if width == 2 && self.cur_c + 1 < cols {
            advance = 2;
        } else if width == 2 {
            advance = 1;
            set_wrap = true;
        } else if self.cur_c + 1 >= cols {
            advance = 0;
            set_wrap = true;
        }
        if !self.autowrap {
            // DECAWM off: the last column is overwritten in place, no pending
            // wrap is remembered for the next character.
            set_wrap = false;
        }
        {
            let (c, r) = (self.cur_c, self.cur_r);
            let grid = self.grid_mut();
            let row = &mut grid[r];
            Self::drop_hidden_tail(row, cols);
            row[c] = Cell {
                ch,
                attrs: attrs.clone(),
            };
            if width == 2 && c + 1 < cols {
                row[c + 1] = Cell::wide_tail();
            }
        }
        self.cur_c = (self.cur_c + advance).min(cols - 1);
        self.wrap_pending = set_wrap;
    }

    fn erase_cells(&mut self, row_idx: usize, from: usize, to: usize) {
        let attrs = self.attrs.clone();
        let cols = self.cols;
        let grid = self.grid_mut();
        let row = &mut grid[row_idx];
        Self::drop_hidden_tail(row, cols);
        for cell in row.iter_mut().take(to).skip(from) {
            *cell = Cell {
                ch: ' ',
                attrs: attrs.clone(),
            };
        }
    }

    fn clear_screen(&mut self, mode: u16) {
        match mode {
            // Cursor to end
            0 => {
                let r = self.cur_r;
                let c = self.cur_c;
                self.erase_cells(r, c, self.cols);
                for i in r + 1..self.rows {
                    self.erase_cells(i, 0, self.cols);
                }
            }
            // Start to cursor
            1 => {
                let r = self.cur_r;
                let c = self.cur_c;
                for i in 0..r {
                    self.erase_cells(i, 0, self.cols);
                }
                self.erase_cells(r, 0, (c + 1).min(self.cols));
            }
            // Everything (3: also scrollback)
            2 | 3 => {
                if mode == 3 && !self.on_alt {
                    self.scrollback.clear();
                    self.held.clear();
                }
                for i in 0..self.rows {
                    self.erase_cells(i, 0, self.cols);
                }
            }
            _ => {}
        }
    }

    fn erase_line(&mut self, mode: u16) {
        let r = self.cur_r;
        let c = self.cur_c;
        match mode {
            0 => self.erase_cells(r, c, self.cols),
            1 => self.erase_cells(r, 0, (c + 1).min(self.cols)),
            2 => self.erase_cells(r, 0, self.cols),
            _ => {}
        }
    }

    fn insert_lines(&mut self, n: usize) {
        let top = self.cur_r.max(self.scroll_top);
        if top > self.scroll_bottom {
            return;
        }
        let bottom = self.scroll_bottom;
        let blank = self.blank_row_cells();
        let grid = self.grid_mut();
        for _ in 0..n {
            grid.remove(bottom);
            grid.insert(top, blank.clone());
        }
    }

    fn delete_lines(&mut self, n: usize) {
        let top = self.cur_r.max(self.scroll_top);
        if top > self.scroll_bottom {
            return;
        }
        let bottom = self.scroll_bottom;
        let blank = self.blank_row_cells();
        let grid = self.grid_mut();
        for _ in 0..n {
            grid.remove(top);
            grid.insert(bottom, blank.clone());
        }
    }

    fn save_cursor(&mut self) {
        self.saved_cursor = Some((self.cur_r, self.cur_c, self.attrs.clone()));
    }

    fn restore_cursor(&mut self) {
        if let Some((r, c, attrs)) = self.saved_cursor.take() {
            self.move_to(r, c);
            self.attrs = attrs;
        } else {
            self.move_to(0, 0);
            self.attrs = Attr::default();
        }
    }

    fn switch_to_alt(&mut self, save_cursor: bool) {
        if self.on_alt {
            return;
        }
        if save_cursor {
            self.save_cursor();
        }
        self.alt = blank_grid(self.cols, self.rows);
        self.on_alt = true;
        self.move_to(0, 0);
    }

    fn switch_to_normal(&mut self, restore_cursor: bool) {
        if !self.on_alt {
            return;
        }
        self.on_alt = false;
        self.alt = blank_grid(self.cols, self.rows);
        if restore_cursor {
            self.restore_cursor();
        } else {
            self.move_to(0, 0);
        }
    }

    fn sgr(&mut self, params: &Params) {
        let groups: Vec<&[u16]> = params.iter().collect();
        // `SGR` with no parameters means a full reset.
        if groups.is_empty() {
            self.attrs = Attr::default();
            return;
        }
        let mut i = 0;
        while i < groups.len() {
            let p = groups[i].first().copied().unwrap_or(0);
            match p {
                0 => self.attrs = Attr::default(),
                1 => self.attrs.bold = true,
                2 => self.attrs.dim = true,
                3 => self.attrs.italic = true,
                4 => self.attrs.underline = true,
                7 => self.attrs.inverse = true,
                22 => {
                    self.attrs.bold = false;
                    self.attrs.dim = false;
                }
                23 => self.attrs.italic = false,
                24 => self.attrs.underline = false,
                27 => self.attrs.inverse = false,
                30..=37 => self.attrs.fg = Some(CellColor::Named((p - 30) as u8)),
                39 => self.attrs.fg = None,
                40..=47 => self.attrs.bg = Some(CellColor::Named((p - 40) as u8)),
                49 => self.attrs.bg = None,
                90..=97 => self.attrs.fg = Some(CellColor::Named((p - 90 + 8) as u8)),
                100..=107 => self.attrs.bg = Some(CellColor::Named((p - 100 + 8) as u8)),
                38 | 48 => {
                    let (color, consumed) = parse_extended_color(&groups[i..]);
                    if p == 38 {
                        self.attrs.fg = color;
                    } else {
                        self.attrs.bg = color;
                    }
                    i += consumed;
                    continue;
                }
                _ => {}
            }
            i += 1;
        }
    }

    /// Render the model back to an ANSI stream: scrollback rows, the live
    /// screen, then the cursor position. Contains no queries and no
    /// size-dependent positioning, so it is safe to replay at any client size.
    fn serialize_capped(&self, max_bytes: usize) -> Vec<u8> {
        let mut screen_probe = Vec::new();
        self.write_screen_part(&mut screen_probe);
        let mut total = REPLAY_RESET.len() + screen_probe.len() + 8;
        let mut tail: VecDeque<Vec<u8>> = VecDeque::new();
        for row in self.scrollback.iter().rev() {
            let mut chunk = Vec::new();
            write_row(&mut chunk, row, self.cols);
            chunk.extend_from_slice(b"\r\n");
            if total + chunk.len() > max_bytes && !tail.is_empty() {
                break;
            }
            total += chunk.len();
            tail.push_front(chunk);
        }
        let mut out = Vec::with_capacity(total);
        out.extend_from_slice(REPLAY_RESET);
        // Paint with auto-wrap off: the client can be at any width (it reports
        // its size while or after this snapshot is in flight), and a row wider
        // than its surface would wrap under DECAWM-on, pushing every row below
        // it down — the wrecked pane after a reattach. Clipped, the rows stay
        // where they belong; live output after the snapshot wraps normally.
        out.extend_from_slice(b"\x1b[?7l");
        for chunk in &tail {
            out.extend_from_slice(chunk);
        }
        self.write_screen_part(&mut out);
        out.extend_from_slice(b"\x1b[?7h");
        self.write_input_modes(&mut out);
        out
    }

    fn serialize(&self) -> Vec<u8> {
        self.serialize_capped(usize::MAX)
    }

    /// Write the live screen + cursor.
    ///
    /// When the alt screen is active the replay is: scrollback + normal
    /// screen, then `1049h` + the alt screen with its own cursor — so both
    /// layers survive a session switch (the old pane keeps its shell session
    /// visible, and a full-screen TUI repaints on top).
    fn write_screen_part(&self, out: &mut Vec<u8>) {
        let cols = self.cols;
        let write_grid = |out: &mut Vec<u8>, grid: &[Row]| {
            let n = grid.len();
            for (i, row) in grid.iter().enumerate() {
                write_row(out, row, cols);
                if i + 1 < n {
                    out.extend_from_slice(b"\r\n");
                }
            }
        };
        write_grid(out, &self.normal);
        if self.on_alt {
            // Home the alt screen before painting it: entering it does not
            // necessarily put its cursor at the origin, and a snapshot painted
            // from wherever it was would be shifted by the difference.
            out.extend_from_slice(b"\x1b[?1049h\x1b[H\x1b[2J");
            let alt = &self.alt;
            write_grid(out, alt);
            out.extend_from_slice(b"\x1b[0m");
            // Cursor is relative to the alt screen top. A full-screen app
            // repaints over this immediately, so an absolute column is safe
            // here and keeps the repaint of its content out of the stream.
            out.extend_from_slice(
                format!("\x1b[{};{}H", self.cur_r + 1, self.cur_c + 1).as_bytes(),
            );
        } else {
            // Writing the rows above leaves the cursor on the last screen row.
            // Move it back relatively: once scrollback is in play the target
            // row is off-screen, and terminals clamp an absolute position to
            // the bottom row instead of restoring the model's cursor.
            self.write_cursor_position(out);
        }
        if !self.cursor_visible {
            out.extend_from_slice(b"\x1b[?25l");
        }
    }

    /// Re-emit the DEC private input modes the running app enabled.
    ///
    /// A replay only paints the screen, and a fresh client — a page reload, a
    /// new pane surface, a second window — starts with every mode off. The app
    /// announced them once at startup and never repeats itself, so without this
    /// a reattached nvim comes back with no mouse reporting, no bracketed paste
    /// and no focus events until it is restarted. Modes the app turned back off
    /// are re-emitted as `l` so a client that kept its surface from an earlier
    /// app does not stay in a stale state either.
    fn write_input_modes(&self, out: &mut Vec<u8>) {
        if self.input_modes.is_empty() {
            return;
        }
        let group = |enabled: bool| {
            self.input_modes
                .iter()
                .filter(|(_, on)| **on == enabled)
                .map(|(code, _)| code.to_string())
                .collect::<Vec<_>>()
                .join(";")
        };
        let set = group(true);
        if !set.is_empty() {
            out.extend_from_slice(format!("\x1b[?{set}h").as_bytes());
        }
        let reset = group(false);
        if !reset.is_empty() {
            out.extend_from_slice(format!("\x1b[?{reset}l").as_bytes());
        }
    }

    /// Place the cursor at the model's row and column on the normal screen.
    ///
    /// The row is reached by a relative up-move, but the *column* is produced
    /// by re-emitting the row's cells up to the cursor instead of an absolute
    /// `CSI … G`. The two disagree: the model counts cells with `unicode-width`
    /// while the client renders each glyph with its own table, so Nerd Font
    /// icons, emoji and ambiguous-width characters can differ by a cell each.
    /// An absolute column then parks the cursor beside the text the client
    /// actually painted — a prompt reattached this way keeps a gap that no
    /// backspace removes, because the gap is the cursor, not the shell's line.
    /// Re-emitting the prefix lets the terminal's own advances decide the
    /// column, exactly as they did for the live output. The cells are what the
    /// row already holds, so the repaint is a no-op: it only restores the
    /// blanks `write_row` trimmed after the cursor.
    fn write_cursor_position(&self, out: &mut Vec<u8>) {
        let up = (self.rows - 1).saturating_sub(self.cur_r);
        if up > 0 {
            out.extend_from_slice(format!("\x1b[{up}A").as_bytes());
        }
        let grid = self.grid();
        let row = &grid[self.cur_r];
        // Only the last painted row is followed by nothing, so only there does
        // the client's cursor already sit at the end of the text `write_row`
        // wrote. Paired with a cursor at that same end, it needs nothing: that
        // is the position the shell's own output left it at, and the only one
        // the two sides agree on without counting cells.
        if self.cur_r + 1 == self.rows && self.cur_c == row_paint_end(row, self.cols) {
            return;
        }
        out.extend_from_slice(b"\x1b[0m\r");
        let mut cur = Attr::default();
        for cell in row.iter().take(self.cur_c) {
            if cell.ch == '\0' {
                continue; // wide-char continuation
            }
            if cell.attrs != cur {
                write_sgr(out, &cell.attrs);
                cur = cell.attrs.clone();
            }
            let mut buf = [0u8; 4];
            out.extend_from_slice(cell.ch.encode_utf8(&mut buf).as_bytes());
        }
    }
}

/// Resize a grid in place, returning rows pushed off the top (when shrinking)
/// so the caller can hold or commit them.
///
/// Rows are never truncated to `cols`: cells past the visible width are kept
/// as a hidden tail, so a transient narrow resize (a client that has not laid
/// out yet) cannot permanently destroy content. Writing to a row drops its
/// tail (see [`ScreenState::drop_hidden_tail`]), and serialization clamps to
/// the current width.
fn resize_grid(grid: &mut Vec<Row>, cols: usize, rows: usize, cursor_row: usize) -> Vec<Row> {
    let mut overflow = Vec::new();
    if rows < grid.len() {
        let extra = grid.len() - rows;
        if cursor_row >= grid.len() - rows {
            // The bottom window keeps the cursor on screen (a full screen
            // shrinks from the top, as a terminal does).
            overflow = grid.drain(..extra).collect();
        } else {
            // The cursor sits above that window: the screen is mostly blank
            // below it, so drop the tail instead of scrolling live content
            // into history.
            grid.truncate(rows);
        }
    }
    while grid.len() < rows {
        grid.push(vec![Cell::blank(); cols]);
    }
    for row in grid.iter_mut() {
        if row.len() < cols {
            row.resize(cols, Cell::blank());
        }
    }
    overflow
}

fn blank_grid(cols: usize, rows: usize) -> Vec<Row> {
    vec![vec![Cell::blank(); cols]; rows]
}

/// SGR 38/48 extended color (256-palette or truecolor), both the semicolon
/// form (`38;5;n`) and the colon form (`38:2:r:g:b`). Returns the color and
/// how many parameter groups were consumed.
fn parse_extended_color(groups: &[&[u16]]) -> (Option<CellColor>, usize) {
    let g0 = groups[0];
    if g0.len() >= 2 {
        // Colon form: one group, sub-parameters inside it.
        return match g0[1] {
            5 if g0.len() >= 3 => (Some(CellColor::Indexed(g0[2].min(255) as u8)), 1),
            2 if g0.len() >= 5 => (
                Some(CellColor::Rgb(
                    g0[2].min(255) as u8,
                    g0[3].min(255) as u8,
                    g0[4].min(255) as u8,
                )),
                1,
            ),
            _ => (None, 1),
        };
    }
    // Semicolon form: separate groups.
    match groups.get(1).and_then(|g| g.first().copied()) {
        Some(5) if groups.len() >= 3 => (
            Some(CellColor::Indexed(
                groups[2].first().copied().unwrap_or(0).min(255) as u8
            )),
            3,
        ),
        Some(2) if groups.len() >= 5 => (
            Some(CellColor::Rgb(
                groups[2].first().copied().unwrap_or(0).min(255) as u8,
                groups[3].first().copied().unwrap_or(0).min(255) as u8,
                groups[4].first().copied().unwrap_or(0).min(255) as u8,
            )),
            5,
        ),
        _ => (None, 1),
    }
}

fn write_row(out: &mut Vec<u8>, row: &[Cell], cols: usize) {
    out.extend_from_slice(b"\x1b[0m");
    let mut cur = Attr::default();
    let end = row_paint_end(row, cols);
    for cell in &row[..end] {
        if cell.ch == '\0' {
            continue; // wide-char continuation
        }
        if cell.attrs != cur {
            write_sgr(out, &cell.attrs);
            cur = cell.attrs.clone();
        }
        let mut buf = [0u8; 4];
        out.extend_from_slice(cell.ch.encode_utf8(&mut buf).as_bytes());
    }
}

/// Last cell index a row paints: trailing default-attribute blanks are
/// invisible, so they are skipped and left as whatever the surface held. The
/// row can hold a hidden tail past the visible width (see `resize_grid`).
fn row_paint_end(row: &[Cell], cols: usize) -> usize {
    let mut end = row.len().min(cols);
    while end > 0 {
        let cell = &row[end - 1];
        if cell.ch == ' ' && cell.attrs.is_default() {
            end -= 1;
        } else {
            break;
        }
    }
    end
}

/// Emit an SGR sequence that switches from "anything" to `to` (rows start
/// from a reset state, so emitting every attribute is always correct).
fn write_sgr(out: &mut Vec<u8>, to: &Attr) {
    out.extend_from_slice(b"\x1b[0");
    let mut parts: Vec<String> = Vec::new();
    if to.bold {
        parts.push("1".into());
    }
    if to.dim {
        parts.push("2".into());
    }
    if to.italic {
        parts.push("3".into());
    }
    if to.underline {
        parts.push("4".into());
    }
    if to.inverse {
        parts.push("7".into());
    }
    for (color, base) in [(to.fg, (30, 90)), (to.bg, (40, 100))] {
        let Some(color) = color else { continue };
        match color {
            CellColor::Named(n) if n < 8 => parts.push((base.0 + n as u16).to_string()),
            CellColor::Named(n) => parts.push((base.1 + (n - 8) as u16).to_string()),
            CellColor::Indexed(i) => {
                parts.push(if base.0 == 30 { "38".into() } else { "48".into() });
                parts.push("5".into());
                parts.push(i.to_string());
            }
            CellColor::Rgb(r, g, b) => {
                parts.push(if base.0 == 30 { "38".into() } else { "48".into() });
                parts.push("2".into());
                parts.push(r.to_string());
                parts.push(g.to_string());
                parts.push(b.to_string());
            }
        }
    }
    if !parts.is_empty() {
        out.push(b';');
        out.extend_from_slice(parts.join(";").as_bytes());
    }
    out.push(b'm');
}

/// CSI parameter helper: the first sub-parameter of the `idx`-th group,
/// treating omitted/zero as `default` (standard CSI semantics).
fn param(params: &Params, idx: usize, default: u16) -> u16 {
    params
        .iter()
        .nth(idx)
        .and_then(|g| g.first().copied())
        .filter(|&v| v != 0)
        .unwrap_or(default)
}

impl Perform for ScreenState {
    fn print(&mut self, ch: char) {
        self.put_char(ch);
    }

    fn execute(&mut self, byte: u8) {
        match byte {
            b'\r' => {
                self.cur_c = 0;
                self.wrap_pending = false;
            }
            b'\n' | 0x0b | 0x0c => self.index(),
            0x08 => {
                self.cur_c = self.cur_c.saturating_sub(1);
                self.wrap_pending = false;
            }
            b'\t' => {
                self.cur_c = (((self.cur_c / 8) + 1) * 8).min(self.cols - 1);
                self.wrap_pending = false;
            }
            // BEL and the rest are inert for the screen model.
            _ => {}
        }
    }

    fn csi_dispatch(&mut self, params: &Params, intermediates: &[u8], _ignore: bool, action: char) {
        let action = action as u8;
        if !intermediates.is_empty() {
            // Private modes arrive with a '?' intermediate; handle only those.
            if intermediates.contains(&b'?') && (action == b'h' || action == b'l') {
                let set = action == b'h';
                for group in params.iter() {
                    match group.first().copied().unwrap_or(0) {
                        25 => self.cursor_visible = set,
                        7 => self.autowrap = set,
                        47 | 1047 => {
                            if set {
                                self.switch_to_alt(false);
                            } else {
                                self.switch_to_normal(false);
                            }
                        }
                        1048 => {
                            if set {
                                self.save_cursor();
                            } else {
                                self.restore_cursor();
                            }
                        }
                        1049 => {
                            if set {
                                self.switch_to_alt(true);
                            } else {
                                self.switch_to_normal(true);
                            }
                        }
                        code if TRACKED_INPUT_MODES.contains(&code) => {
                            self.input_modes.insert(code, set);
                        }
                        // Everything else (2026 sync, 1/66 application keypad…)
                        // leaves no painted trace and is not restored.
                        _ => {}
                    }
                }
            }
            return;
        }
        match action {
            b'@' => {
                // ICH: insert blanks at the cursor.
                let n = param(params, 0, 1) as usize;
                let r = self.cur_r;
                let c = self.cur_c;
                let cols = self.cols;
                let attrs = self.attrs.clone();
                let grid = self.grid_mut();
                let row = &mut grid[r];
                Self::drop_hidden_tail(row, cols);
                for _ in 0..n {
                    if c < cols {
                        row.insert(c, Cell {
                            ch: ' ',
                            attrs: attrs.clone(),
                        });
                        row.truncate(cols);
                    }
                }
            }
            b'A' => {
                let n = param(params, 0, 1) as usize;
                self.move_to(self.cur_r.saturating_sub(n), self.cur_c);
            }
            b'B' | b'e' => {
                let n = param(params, 0, 1) as usize;
                self.move_to((self.cur_r + n).min(self.rows - 1), self.cur_c);
            }
            b'C' | b'a' => {
                let n = param(params, 0, 1) as usize;
                self.cur_c = (self.cur_c + n).min(self.cols - 1);
                self.wrap_pending = false;
            }
            b'D' => {
                let n = param(params, 0, 1) as usize;
                self.cur_c = self.cur_c.saturating_sub(n);
                self.wrap_pending = false;
            }
            b'E' => {
                let n = param(params, 0, 1) as usize;
                self.move_to((self.cur_r + n).min(self.rows - 1), 0);
            }
            b'F' => {
                let n = param(params, 0, 1) as usize;
                self.move_to(self.cur_r.saturating_sub(n), 0);
            }
            b'G' | b'`' => {
                let n = param(params, 0, 1) as usize;
                self.cur_c = (n - 1).min(self.cols - 1);
                self.wrap_pending = false;
            }
            b'H' | b'f' => {
                let r = param(params, 0, 1) as usize;
                let c = param(params, 1, 1) as usize;
                self.move_to(r - 1, c - 1);
            }
            b'd' => {
                let n = param(params, 0, 1) as usize;
                self.move_to((n - 1).min(self.rows - 1), self.cur_c);
            }
            b'J' => self.clear_screen(param(params, 0, 0)),
            b'K' => self.erase_line(param(params, 0, 0)),
            b'm' => self.sgr(params),
            b'L' => self.insert_lines(param(params, 0, 1) as usize),
            b'M' => self.delete_lines(param(params, 0, 1) as usize),
            b'P' => {
                // DCH: delete characters at the cursor.
                let n = param(params, 0, 1) as usize;
                let r = self.cur_r;
                let c = self.cur_c;
                let cols = self.cols;
                let attrs = self.attrs.clone();
                let grid = self.grid_mut();
                let row = &mut grid[r];
                Self::drop_hidden_tail(row, cols);
                for _ in 0..n {
                    if c < cols {
                        row.remove(c);
                        row.push(Cell {
                            ch: ' ',
                            attrs: attrs.clone(),
                        });
                    }
                }
            }
            b'S' => {
                // SU: scroll the region up n lines.
                let n = param(params, 0, 1) as usize;
                for _ in 0..n {
                    self.scroll_up();
                }
            }
            b'T' => {
                let n = param(params, 0, 1) as usize;
                for _ in 0..n {
                    self.scroll_down();
                }
            }
            b'X' => {
                let n = param(params, 0, 1) as usize;
                let c = self.cur_c;
                self.erase_cells(self.cur_r, c, (c + n).min(self.cols));
            }
            b'r' => {
                let top = param(params, 0, 1).max(1) as usize - 1;
                let bottom = param(params, 1, self.rows as u16) as usize - 1;
                if top < bottom && bottom < self.rows {
                    self.scroll_top = top;
                    self.scroll_bottom = bottom;
                    self.move_to(0, 0);
                }
            }
            b's' => self.save_cursor(),
            b'u' => self.restore_cursor(),
            _ => {}
        }
    }

    fn esc_dispatch(&mut self, intermediates: &[u8], _ignore: bool, byte: u8) {
        if !intermediates.is_empty() {
            return; // charset designations (ESC ( B …) — inert here
        }
        match byte {
            b'D' => self.index(), // IND
            b'E' => {
                self.index(); // NEL
                self.cur_c = 0;
            }
            b'M' => self.reverse_index(), // RI
            b'7' => self.save_cursor(),   // DECSC
            b'8' => self.restore_cursor(), // DECRC
            b'c' => {
                // RIS: full reset.
                self.normal = blank_grid(self.cols, self.rows);
                self.alt = blank_grid(self.cols, self.rows);
                self.on_alt = false;
                self.scrollback.clear();
                self.held.clear();
                self.scroll_top = 0;
                self.scroll_bottom = self.rows - 1;
                self.attrs = Attr::default();
                self.saved_cursor = None;
                self.cursor_visible = true;
                self.input_modes.clear();
                self.move_to(0, 0);
            }
            _ => {}
        }
    }

    fn hook(&mut self, _params: &Params, _intermediates: &[u8], _ignore: bool, _action: char) {}

    fn put(&mut self, _byte: u8) {}

    fn unhook(&mut self) {}

    fn osc_dispatch(&mut self, _params: &[&[u8]], _bell_terminated: bool) {}
}

#[cfg(test)]
mod tests {
    use super::*;

    fn screen() -> ReplayScreen {
        ReplayScreen::new(80, 24)
    }

    /// Strip escape sequences for plain-text content assertions (rows are
    /// serialized with per-row SGR resets, which are by design).
    fn visible(bytes: &[u8]) -> String {
        let text = String::from_utf8_lossy(bytes).to_string();
        let mut out = String::new();
        let mut chars = text.chars().peekable();
        while let Some(c) = chars.next() {
            if c == '\x1b' {
                for e in chars.by_ref() {
                    if e.is_ascii_alphabetic() {
                        break;
                    }
                }
            } else {
                out.push(c);
            }
        }
        out
    }

    #[test]
    fn plain_lines_survive_replay() {
        let mut s = screen();
        s.feed(b"one\r\ntwo\r\nthree\r\n$ ");
        let out = s.serialize();
        assert!(visible(&out).contains("one\r\ntwo\r\nthree\r\n$"), "got: {out:?}");
    }

    #[test]
    fn replay_restores_the_input_modes_the_app_enabled() {
        // nvim's startup: alt screen, mouse drag reporting, SGR encoding.
        let mut s = screen();
        s.feed(b"\x1b[?1049h\x1b[?1002h\x1b[?1006h\x1b[?2004h");
        let out = s.serialize();
        let text = String::from_utf8_lossy(&out);
        assert!(
            text.contains("\x1b[?1002;1006;2004h"),
            "mouse/paste modes not restored: {text:?}"
        );
    }

    #[test]
    fn replay_turns_input_modes_back_off() {
        let mut s = screen();
        s.feed(b"\x1b[?1002h\x1b[?1006h");
        s.feed(b"\x1b[?1002l\x1b[?1006l");
        let out = s.serialize();
        let text = String::from_utf8_lossy(&out);
        assert!(
            text.contains("\x1b[?1002;1006l"),
            "disabled modes not replayed as off: {text:?}"
        );
        assert!(!text.contains("\x1b[?1002;1006h"), "stale enable: {text:?}");
    }

    #[test]
    fn replay_does_not_restore_screen_modes_it_paints_itself() {
        let mut s = screen();
        // 25 (cursor) and 7 (autowrap) are serialized by the model itself;
        // 2026 must never come back, or the client waits for a frame that ended.
        s.feed(b"\x1b[?25l\x1b[?2026h");
        let out = s.serialize();
        let text = String::from_utf8_lossy(&out);
        assert!(text.contains("\x1b[?25l"), "cursor visibility lost: {text:?}");
        assert!(!text.contains("2026"), "sync mode replayed: {text:?}");
    }

    #[test]
    fn full_reset_drops_tracked_input_modes() {
        let mut s = screen();
        s.feed(b"\x1b[?1002h\x1b[?1006h");
        s.feed(b"\x1bc");
        let out = s.serialize();
        let text = String::from_utf8_lossy(&out);
        assert!(!text.contains("1002"), "RIS left mouse mode on: {text:?}");
    }

    #[test]
    fn tui_repaints_do_not_accumulate() {
        let mut s = screen();
        // Simulate an Ink-style spinner: repaint the same row over and over.
        for frame in ["Working · 1s", "Working · 2s", "Working · 3s"] {
            let cmd = format!("\x1b[5;2H\x1b[2K{frame}");
            s.feed(cmd.as_bytes());
        }
        let out = s.serialize();
        let text = String::from_utf8_lossy(&out);
        assert!(!text.contains("Working · 1s"), "stale frame kept: {text:?}");
        assert!(!text.contains("Working · 2s"), "stale frame kept: {text:?}");
        // The current frame is painted as a row and re-emitted by the cursor
        // placement (its row is not the last one, so that is how the cursor
        // gets back onto it) — both at the same position, never side by side.
        assert!(text.contains("Working · 3s"), "got: {text:?}");
        assert!(!text.contains("Working · 3sWorking"), "duplicated row: {text:?}");
    }

    #[test]
    fn session_switch_replay_is_stable() {
        // Replaying the serialization into a fresh screen (what a client does
        // on attach) must reproduce the same visible state, not add lines.
        let mut a = screen();
        a.feed(b"$ mlai\r\n");
        for i in 0..5 {
            let cmd = format!("\x1b[10;2H\x1b[2Kframe {i}");
            a.feed(cmd.as_bytes());
        }
        let first = a.serialize();
        let mut b = screen();
        b.feed(&first);
        assert_eq!(b.serialize(), first);
    }

    #[test]
    fn colors_are_preserved() {
        let mut s = screen();
        s.feed(b"\x1b[1;31mbold red\x1b[0m plain");
        let out = s.serialize();
        let text = visible(&out);
        assert!(text.contains("bold red plain"), "got: {text:?}");
        assert!(out.windows(8).any(|w| w == *b"[0;1;31m"), "bold red SGR lost: {text:?}");
    }

    #[test]
    fn alt_screen_content_is_replayed_under_1049() {
        let mut s = screen();
        s.feed(b"shell output\r\n");
        s.feed(b"\x1b[?1049h\x1b[2J\x1b[H");
        // Repaint the TUI a few times.
        for i in 0..3 {
            let cmd = format!("\x1b[3;2H\x1b[2Khtop frame {i}");
            s.feed(cmd.as_bytes());
        }
        let out = s.serialize();
        let text = String::from_utf8_lossy(&out);
        assert!(text.contains("shell output"), "lost normal scrollback: {text:?}");
        assert!(text.contains("\x1b[?1049h"), "alt screen not entered: {text:?}");
        assert!(text.matches("htop frame 2").count() == 1, "got: {text:?}");
        assert!(!text.contains("htop frame 0"), "stale frame kept: {text:?}");
    }

    #[test]
    fn lines_scrolled_off_go_to_scrollback() {
        let mut s = ReplayScreen::new(20, 3);
        s.feed(b"a\r\nb\r\nc\r\nd\r\ne");
        let out = s.serialize();
        let text = visible(&out);
        assert_eq!(text.matches("\r\n").count(), 4, "got: {text:?}");
        assert!(text.starts_with("a\r\nb\r\n"), "got: {text:?}");
        assert!(text.ends_with("\r\ne"), "got: {text:?}");
    }

    #[test]
    fn scroll_region_scrolls_without_polluting_scrollback() {
        // vim-style: DECSTBM region scrolling must not append to scrollback.
        let mut s = ReplayScreen::new(20, 6);
        s.feed(b"\x1b[2;5r");
        for i in 0..10 {
            let cmd = format!("\x1b[5;1Hline {i}\r\n");
            s.feed(cmd.as_bytes());
        }
        let out = s.serialize();
        let text = String::from_utf8_lossy(&out);
        assert!(text.matches("\r\n").count() <= 5, "rows leaked: {text:?}");
    }

    #[test]
    fn cursor_follows_the_prompt_text_not_an_absolute_column() {
        // A shell prompt with a right-aligned segment: the row runs to the far
        // right, then the shell returns the cursor to the input position. The
        // replay must leave the cursor right after the painted prompt (its own
        // text advance), not at a column counted from the model's cell widths:
        // a glyph the client renders one column wider or narrower would park it
        // beside the prompt, leaving a gap backspace cannot remove.
        let mut s = ReplayScreen::new(40, 4);
        s.feed(b"$ \x1b[30Gstatus\r\x1b[2C");
        let out = s.serialize();
        let text = String::from_utf8_lossy(&out);
        assert!(!text.contains("\x1b[3G"), "absolute column cursor: {text:?}");
        assert!(text.ends_with("\x1b[0m\r$ \x1b[?7h"), "cursor not after prompt: {text:?}");
    }

    #[test]
    fn replayed_cursor_restores_trimmed_prompt_padding() {
        // The cursor can sit past the last non-blank cell (a prompt ending in
        // spaces). Trailing blanks are trimmed from the painted row, so the
        // cursor position has to put them back instead of jumping over them.
        let mut s = ReplayScreen::new(20, 3);
        s.feed(b"prompt$   ");
        let out = s.serialize();
        let text = String::from_utf8_lossy(&out);
        assert!(text.ends_with("\x1b[0m\rprompt$   \x1b[?7h"), "got: {text:?}");
    }

    #[test]
    fn replay_has_no_cursor_queries() {
        let mut s = screen();
        s.feed(b"hello \x1b[6nworld");
        let out = s.serialize();
        let text = String::from_utf8_lossy(&out);
        assert!(text.contains("hello world"), "got: {text:?}");
        // No DSR/DA query sequences survive into the replay.
        assert!(!out.windows(3).any(|w| w == *b"\x1b[6"), "query replayed");
    }

    #[test]
    fn capped_serialization_drops_oldest_rows() {
        let mut s = ReplayScreen::new(20, 3);
        for i in 0..200 {
            let cmd = format!("line-{i:04}\r\n");
            s.feed(cmd.as_bytes());
        }
        let out = s.serialize_capped(400);
        let text = String::from_utf8_lossy(&out);
        assert!(out.len() <= 400, "cap ignored: {} bytes", out.len());
        assert!(text.contains("line-0199"), "lost newest: {text:?}");
    }

    #[test]
    fn wide_chars_render() {
        let mut s = screen();
        s.feed("你好\r\nok".as_bytes());
        let out = s.serialize();
        let text = visible(&out);
        assert!(text.contains("你好\r\nok"), "got: {text:?}");
    }

    #[test]
    fn transient_resize_round_trips() {
        // A client attaches at the size it computes before the pane has laid
        // out (often narrower and shorter), then resizes to the real one.
        // Treating that shrink as history and truncating rows to its width
        // wrecked the pane and appended one more frozen screen copy each
        // switch. The oscillation must be reversible.
        let mut s = ReplayScreen::new(40, 8);
        for i in 0..8 {
            s.feed(format!("line-{i}-with-some-content\r\n").as_bytes());
        }
        s.feed(b"$ ");
        let before = s.serialize();
        for _ in 0..3 {
            s.resize(20, 4);
            s.resize(40, 8);
        }
        assert_eq!(s.serialize(), before);
    }

    #[test]
    fn rows_held_by_a_real_shrink_become_history_on_scroll() {
        // A shrink that is not undone must not lose the rows either: they go to
        // scrollback (in order) as soon as real output scrolls the screen.
        let mut s = ReplayScreen::new(20, 4);
        s.feed(b"a\r\nb\r\nc\r\nd");
        s.resize(20, 2);
        s.feed(b"\r\ne");
        let text = visible(&s.serialize());
        assert!(text.contains("a\r\nb\r\nc\r\nd\r\ne"), "got: {text:?}");
    }

    #[test]
    fn replay_replaces_previous_content() {
        // A snapshot written into a surface that still shows an older snapshot
        // must replace it, not stack a second copy below it.
        let mut s = screen();
        s.feed(b"one\r\ntwo\r\n$ ");
        let snapshot = s.serialize();
        let mut client = screen();
        client.feed(&snapshot);
        let once = client.serialize();
        client.feed(&snapshot);
        assert_eq!(client.serialize(), once);
    }

    #[test]
    fn resize_anchors_content_to_bottom() {
        let mut s = ReplayScreen::new(80, 24);
        s.feed(b"top line\r\nprompt$ ");
        s.resize(40, 10);
        let out = s.serialize();
        let text = visible(&out);
        assert!(text.contains("top line"), "lost line on shrink: {text:?}");
        assert!(text.contains("prompt$"), "got: {text:?}");
    }

    #[test]
    fn prompt_row_stays_one_row_only_at_the_width_it_was_written() {
        // A prompt with a right-aligned segment ends at the last column, so the
        // row is exactly as wide as the terminal that wrote it. Parsing those
        // bytes at a narrower width wraps the row and leaves the padding plus
        // the segment on a second, almost blank line — which is what showed up
        // directly above the prompt after a pane was restored. Hence the size
        // the bytes were written at has to travel with them.
        let prompt = "\u{1b}[32m\u{279c}\u{1b}[0m \u{1b}[36m~/projects/zem\u{1b}[0m \u{1b}[2mgit:(main)\u{1b}[0m";
        let stream = format!("{prompt}\u{1b}[95G\u{1b}[90m14:03\u{1b}[0m\r\u{1b}[13C");

        let mut exact = ReplayScreen::new(100, 6);
        exact.feed(stream.as_bytes());
        let exact_text = visible(&exact.serialize());
        assert_eq!(
            exact_text.matches("14:03").count(),
            1,
            "segment split at its own width: {exact_text:?}"
        );

        let mut narrower = ReplayScreen::new(80, 6);
        narrower.feed(stream.as_bytes());
        let narrower_text = visible(&narrower.serialize());
        // Parsed at a narrower width than the row was written at, the
        // right-aligned segment spills onto the next line instead of ending
        // the row: that spilled line is the phantom row that used to sit
        // above the prompt.
        assert!(
            narrower_text.contains("1\r\n4:03"),
            "expected the segment to spill onto its own row: {narrower_text:?}"
        );
    }

    #[test]
    fn snapshot_wider_than_the_client_does_not_wrap() {
        // The model ran at 100 cols; the client attaches at 80 before its own
        // resize lands. Under auto-wrap the right-aligned segment would spill
        // onto its own row and push the whole screen down; with DECAWM off
        // around the snapshot it is clipped instead.
        let prompt = "\u{1b}[32m\u{279c}\u{1b}[0m \u{1b}[36m~/projects/zem\u{1b}[0m \u{1b}[2mgit:(main)\u{1b}[0m";
        let stream = format!("{prompt}\u{1b}[95G\u{1b}[90m14:03\u{1b}[0m\r\u{1b}[13C");

        let mut model = ReplayScreen::new(100, 6);
        model.feed(stream.as_bytes());
        let out = model.serialize();

        let text = String::from_utf8_lossy(&out);
        assert!(text.contains("\x1b[?7l"), "autowrap not disabled: {text:?}");
        assert!(text.ends_with("\x1b[?7h"), "autowrap not restored: {text:?}");

        let mut client = ReplayScreen::new(80, 6);
        client.feed(&out);
        let client_text = visible(&client.serialize());
        assert!(
            !client_text.contains("1\r\n4:03"),
            "segment wrapped in a narrower client: {client_text:?}"
        );
        assert!(
            client_text.contains("~/projects/zem"),
            "prompt lost: {client_text:?}"
        );
    }

    #[test]
    fn live_output_wraps_normally_after_a_snapshot() {
        // The ?7h at the end must hand auto-wrap back to live output: text fed
        // after the snapshot wraps at the margin instead of overwriting the
        // last column in place.
        let mut model = ReplayScreen::new(20, 4);
        model.feed(b"$ ");
        let snapshot = model.serialize();
        assert!(String::from_utf8_lossy(&snapshot).ends_with("\x1b[?7h"));

        let mut client = ReplayScreen::new(10, 4);
        client.feed(&snapshot);
        assert!(client.state.autowrap, "snapshot left autowrap off");
        client.feed(b"\r\nabcdefghijKLMNO");
        let text = visible(&client.serialize());
        assert!(text.contains("abcdefghij\r\nKLMNO"), "no wrapping: {text:?}");
    }

    #[test]
    fn hidden_cursor_is_restored() {
        let mut s = screen();
        s.feed(b"\x1b[?25lhidden");
        let out = s.serialize();
        let text = String::from_utf8_lossy(&out);
        assert!(text.contains("\x1b[?25l"), "got: {text:?}");
    }
}

