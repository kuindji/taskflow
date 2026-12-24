// Ported from pingdotgg/t3code@9b5a8d8c6ef00f06512358235f32dc091738a057,
// apps/mobile/modules/t3-terminal/ios/VTTerminalViewport.swift.
// Copyright (c) 2026 T3 Tools Inc. MIT License; see THIRD_PARTY_LICENSES.md.

import CoreText
import GhosttyVt
import UIKit

struct TerminalGrid: Equatable {
  var cols: Int
  var rows: Int
}

final class VTTerminalViewport: UIView {
  // Swift's C importer omits the casted flag macros declared in ghostty/vt/style.h.
  private struct StyleFlags: OptionSet {
    let rawValue: UInt16
    static let bold = Self(rawValue: 1 << 0)
    static let italic = Self(rawValue: 1 << 1)
    static let faint = Self(rawValue: 1 << 2)
    static let inverse = Self(rawValue: 1 << 4)
    static let invisible = Self(rawValue: 1 << 5)
    static let strikethrough = Self(rawValue: 1 << 6)
    static let underline = Self(rawValue: 7 << 8)
  }

  private var terminal: GhosttyTerminal?
  private var state: GhosttyRenderState?
  private var iterator: GhosttyRenderStateRowIterator?
  private var cells: GhosttyRenderStateRowCells?
  private var mouseEncoder: GhosttyMouseEncoder?
  private var mouseEvent: GhosttyMouseEvent?
  private var syncTimeout: DispatchWorkItem?
  /// The terminal's size. It can be larger than what fits; the rest is clipped.
  private var grid = TerminalGrid(cols: 0, rows: 0)
  private var gridScale: CGFloat = 0
  private var cellSize = CGSize(width: 1, height: 1)
  private var font = UIFont.monospacedSystemFont(ofSize: 10, weight: .regular)
  // Indexed by bold | italic << 1. Glyph and color caches keep CoreText layout out of the
  // per-cell path; only cells the primary font cannot draw go through NSString.
  private var styledFonts: [UIFont] = []
  private var glyphCache: [[UInt32: CGGlyph]] = []
  private var colorCache: [UInt32: CGColor] = [:]
  private var runGlyphs: [CGGlyph] = []
  private var runPositions: [CGPoint] = []
  private var glyphRuns: [GlyphRun] = []
  private var decorations: [Decoration] = []
  private var defaultPalette = [GhosttyColorRgb](repeating: GhosttyColorRgb(), count: 256)
  private var graphemeBuffer = [UInt8](repeating: 0, count: 32)

  var hasTerminal: Bool { terminal != nil }

  deinit {
    reset()
  }

  func start() -> Bool {
    if terminal != nil { return true }
    guard ghostty_terminal_new(nil, &terminal, 1, 1) == GHOSTTY_SUCCESS,
      ghostty_render_state_new(nil, &state) == GHOSTTY_SUCCESS,
      ghostty_render_state_row_iterator_new(nil, &iterator) == GHOSTTY_SUCCESS,
      ghostty_render_state_row_cells_new(nil, &cells) == GHOSTTY_SUCCESS,
      ghostty_mouse_encoder_new(nil, &mouseEncoder) == GHOSTTY_SUCCESS,
      ghostty_mouse_event_new(nil, &mouseEvent) == GHOSTTY_SUCCESS
    else {
      reset()
      return false
    }
    defaultPalette.withUnsafeMutableBufferPointer {
      _ = ghostty_terminal_get(terminal, GHOSTTY_TERMINAL_DATA_COLOR_PALETTE_DEFAULT, $0.baseAddress)
    }
    // libghostty-vt starts with mode 2027 off, which splits ZWJ and skin-tone emoji into separate
    // cells. The Ghostty app defaults it on.
    var graphemeClusters = GhosttyTerminalModeConfig(mode: ghostty_mode_new(2027, false), value: true)
    ghostty_terminal_set(terminal, GHOSTTY_TERMINAL_OPT_MODE_DEFAULT, &graphemeClusters)
    // Swipes on the alternate screen become cursor keys (pagers like less), as in Ghostty.
    var alternateScroll = GhosttyTerminalModeConfig(mode: ghostty_mode_new(1007, false), value: true)
    ghostty_terminal_set(terminal, GHOSTTY_TERMINAL_OPT_MODE_DEFAULT, &alternateScroll)
    var scrollback = 10_000_000
    ghostty_terminal_set(terminal, GHOSTTY_TERMINAL_OPT_SCROLLBACK_MAX_BYTES, &scrollback)
    // No GHOSTTY_TERMINAL_OPT_WRITE_PTY: the backend answers what programs ask, never this view.
    return true
  }

  /// Frees the terminal.
  func reset() {
    syncTimeout?.cancel()
    syncTimeout = nil
    if let mouseEvent { ghostty_mouse_event_free(mouseEvent) }
    if let mouseEncoder { ghostty_mouse_encoder_free(mouseEncoder) }
    if let cells { ghostty_render_state_row_cells_free(cells) }
    if let iterator { ghostty_render_state_row_iterator_free(iterator) }
    if let state { ghostty_render_state_free(state) }
    if let terminal { ghostty_terminal_free(terminal) }
    mouseEvent = nil
    mouseEncoder = nil
    cells = nil
    iterator = nil
    state = nil
    terminal = nil
    grid = TerminalGrid(cols: 0, rows: 0)
    setNeedsDisplay()
  }

  /// Back to an empty terminal with default modes, at the same size.
  func clear() {
    guard let terminal else { return }
    ghostty_terminal_reset(terminal)
    syncTimeout?.cancel()
    syncTimeout = nil
    setNeedsDisplay()
  }

  func feed(_ data: Data) {
    guard let terminal, !data.isEmpty else { return }
    data.withUnsafeBytes { bytes in
      ghostty_terminal_vt_write(terminal, bytes.bindMemory(to: UInt8.self).baseAddress, bytes.count)
    }
    // Synchronized output (mode 2026) holds the last complete frame until the program
    // releases it, or for at most a second, as Ghostty does.
    if modeEnabled(2026) {
      guard syncTimeout == nil else { return }
      let timeout = DispatchWorkItem { [weak self] in
        self?.syncTimeout = nil
        self?.setNeedsDisplay()
      }
      syncTimeout = timeout
      DispatchQueue.main.asyncAfter(deadline: .now() + 1, execute: timeout)
      return
    }
    syncTimeout?.cancel()
    syncTimeout = nil
    setNeedsDisplay()
  }

  func scroll(rows: Int) {
    guard let terminal else { return }
    var scroll = GhosttyTerminalScrollViewport()
    scroll.tag = GHOSTTY_TERMINAL_SCROLL_VIEWPORT_DELTA
    scroll.value.delta = rows
    ghostty_terminal_scroll_viewport(terminal, scroll)
    setNeedsDisplay()
  }

  /// Routes a swipe like a wheel: wheel reports when the app tracks the mouse, cursor keys on
  /// the alternate screen (no scrollback; DEC 1007, as Ghostty does), otherwise history.
  /// Returns input for the PTY, or nil after scrolling the viewport.
  func scrollInput(rows: Int, at point: CGPoint) -> String? {
    guard terminal != nil, rows != 0 else { return nil }
    if terminalFlag(GHOSTTY_TERMINAL_DATA_MOUSE_TRACKING), let report = wheelReport(up: rows < 0, at: point) {
      return String(repeating: report, count: abs(rows))
    }
    if isAlternateScreen, modeEnabled(1007) {
      let applicationCursor = modeEnabled(1)
      let key = rows < 0 ? (applicationCursor ? "\u{1B}OA" : "\u{1B}[A") : (applicationCursor ? "\u{1B}OB" : "\u{1B}[B")
      return String(repeating: key, count: abs(rows))
    }
    scroll(rows: rows)
    return nil
  }

  private var isAlternateScreen: Bool {
    var screen = GHOSTTY_TERMINAL_SCREEN_PRIMARY
    return ghostty_terminal_get(terminal, GHOSTTY_TERMINAL_DATA_ACTIVE_SCREEN, &screen) == GHOSTTY_SUCCESS
      && screen == GHOSTTY_TERMINAL_SCREEN_ALTERNATE
  }

  private func terminalFlag(_ data: GhosttyTerminalData) -> Bool {
    var value = false
    return ghostty_terminal_get(terminal, data, &value) == GHOSTTY_SUCCESS && value
  }

  /// DEC mode 2004: a paste goes out between markers, as one block.
  var isBracketedPaste: Bool { modeEnabled(2004) }

  private func modeEnabled(_ mode: UInt16) -> Bool {
    var config = GhosttyTerminalModeConfig(mode: ghostty_mode_new(mode, false), value: false)
    return ghostty_terminal_get(terminal, GHOSTTY_TERMINAL_DATA_MODE, &config) == GHOSTTY_SUCCESS && config.value
  }

  private func wheelReport(up: Bool, at point: CGPoint) -> String? {
    guard let terminal, let mouseEncoder, let mouseEvent, grid.cols > 0, grid.rows > 0 else { return nil }
    let scale = max(gridScale, 1)
    ghostty_mouse_encoder_set_from_terminal(mouseEncoder, terminal)
    var size = GhosttyMouseEncoderSize()
    size.size = MemoryLayout<GhosttyMouseEncoderSize>.size
    size.cell_width = UInt32((cellSize.width * scale).rounded())
    size.cell_height = UInt32((cellSize.height * scale).rounded())
    size.screen_width = size.cell_width * UInt32(grid.cols)
    size.screen_height = size.cell_height * UInt32(grid.rows)
    ghostty_mouse_encoder_set(mouseEncoder, GHOSTTY_MOUSE_ENCODER_OPT_SIZE, &size)
    ghostty_mouse_event_set_action(mouseEvent, GHOSTTY_MOUSE_ACTION_PRESS)
    ghostty_mouse_event_set_button(mouseEvent, up ? GHOSTTY_MOUSE_BUTTON_FOUR : GHOSTTY_MOUSE_BUTTON_FIVE)
    ghostty_mouse_event_set_mods(mouseEvent, 0)
    let maxX = Float(size.screen_width) - 1
    let maxY = Float(size.screen_height) - 1
    ghostty_mouse_event_set_position(
      mouseEvent,
      GhosttyMousePosition(
        x: min(max(Float(point.x * scale), 0), maxX), y: min(max(Float(point.y * scale), 0), maxY)))
    var bytes = [UInt8](repeating: 0, count: 64)
    var written = 0
    guard ghostty_mouse_encoder_encode(mouseEncoder, mouseEvent, &bytes, bytes.count, &written) == GHOSTTY_SUCCESS,
      written > 0
    else { return nil }
    return String(bytes: bytes.prefix(written), encoding: .utf8)
  }

  func scrollToBottom() {
    guard let terminal else { return }
    var scroll = GhosttyTerminalScrollViewport()
    scroll.tag = GHOSTTY_TERMINAL_SCROLL_VIEWPORT_BOTTOM
    ghostty_terminal_scroll_viewport(terminal, scroll)
    setNeedsDisplay()
  }

  /// Keeps the terminal at `fixedGrid`, or at what fits while there is none. Returns what fits.
  func resize(font: UIFont, scale: CGFloat, fixedGrid: TerminalGrid?) -> TerminalGrid {
    let previousCellSize = cellSize
    if font != self.font || styledFonts.isEmpty {
      self.font = font
      let bold = font.fontDescriptor.withSymbolicTraits(.traitBold)
        .map { UIFont(descriptor: $0, size: font.pointSize) } ?? font
      styledFonts = [font, bold, Self.italic(font), Self.italic(bold)]
      glyphCache = Array(repeating: [:], count: 4)
    }
    cellSize = CGSize(
      width: ceil(("M" as NSString).size(withAttributes: [.font: font]).width * scale) / scale,
      height: ceil(font.lineHeight * scale) / scale)
    let fitted = TerminalGrid(
      cols: max(1, min(400, Int(bounds.width / cellSize.width))),
      rows: max(1, min(200, Int(bounds.height / cellSize.height))))
    let newGrid = fixedGrid ?? fitted
    if let terminal, newGrid != grid || previousCellSize != cellSize || gridScale != scale {
      // A held frame was laid out for the old grid; the new one draws immediately, as in Ghostty.
      syncTimeout?.cancel()
      syncTimeout = nil
      contentScaleFactor = scale
      gridScale = scale
      grid = newGrid
      ghostty_terminal_resize(
        terminal, UInt16(clamping: max(grid.cols, 1)), UInt16(clamping: max(grid.rows, 1)),
        UInt32((cellSize.width * scale).rounded()), UInt32((cellSize.height * scale).rounded()))
    }
    setNeedsDisplay()
    return fitted
  }

  /// The family's italic, or the font slanted when it has none, as JetBrains Mono in this app.
  private static func italic(_ font: UIFont) -> UIFont {
    let descriptor = font.fontDescriptor
    let italic = descriptor.withSymbolicTraits(descriptor.symbolicTraits.union(.traitItalic))
      ?? descriptor.withMatrix(CGAffineTransform(a: 1, b: 0, c: 0.2, d: 1, tx: 0, ty: 0))
    return UIFont(descriptor: italic, size: font.pointSize)
  }

  func applyTheme(_ theme: TerminalTheme) {
    guard let terminal else { return }
    var fg = Self.rgb(theme.foreground) ?? GhosttyColorRgb(r: 255, g: 255, b: 255)
    var bg = Self.rgb(theme.background) ?? GhosttyColorRgb(r: 0, g: 0, b: 0)
    var cursorColor = Self.rgb(theme.cursor) ?? fg
    var palette = defaultPalette
    for (index, text) in theme.palette.prefix(16).enumerated() {
      if let color = Self.rgb(text) { palette[index] = color }
    }
    ghostty_terminal_set(terminal, GHOSTTY_TERMINAL_OPT_COLOR_FOREGROUND, &fg)
    ghostty_terminal_set(terminal, GHOSTTY_TERMINAL_OPT_COLOR_BACKGROUND, &bg)
    ghostty_terminal_set(terminal, GHOSTTY_TERMINAL_OPT_COLOR_CURSOR, &cursorColor)
    palette.withUnsafeBufferPointer {
      _ = ghostty_terminal_set(terminal, GHOSTTY_TERMINAL_OPT_COLOR_PALETTE, $0.baseAddress)
    }
    setNeedsDisplay()
  }

  /// What the view shows, with wrapped rows joined.
  func viewportText() -> String? {
    var text = ""
    var wrapped = false
    guard visitRows({ row, cells in
      if row > 0 && !wrapped { text.append("\n") }
      while ghostty_render_state_row_cells_next(cells) {
        let grapheme = self.readGrapheme(cells)
        if grapheme.isEmpty {
          if !self.isWideSpacer(cells) { text.append(" ") }
        } else {
          text += grapheme
        }
      }
      wrapped = self.currentRowWraps()
      if !wrapped {
        while text.last == " " { text.removeLast() }
      }
    }) else { return nil }
    return text
  }

  private func currentRowWraps() -> Bool {
    var raw = GhosttyRow()
    var wraps = false
    guard let iterator,
      ghostty_render_state_row_get(iterator, GHOSTTY_RENDER_STATE_ROW_DATA_RAW, &raw) == GHOSTTY_SUCCESS,
      ghostty_row_get(raw, GHOSTTY_ROW_DATA_WRAP, &wraps) == GHOSTTY_SUCCESS
    else { return false }
    return wraps
  }

  private struct Glyph {
    var text: String
    var rect: CGRect
    var attributes: [NSAttributedString.Key: Any]
  }

  override func draw(_ rect: CGRect) {
    guard let context = UIGraphicsGetCurrentContext(), let state, !styledFonts.isEmpty else { return }
    var colors = GhosttyRenderStateColors()
    colors.size = MemoryLayout<GhosttyRenderStateColors>.size
    var cursor = GhosttyRenderStateCursor()
    cursor.size = MemoryLayout<GhosttyRenderStateCursor>.size
    // During a synchronized-output hold, any redraw (a keystroke's scroll to bottom, a queued
    // display) repaints the last complete frame instead of the half-written live screen.
    _ = visitRows(refresh: syncTimeout == nil, { row, cells in
      self.drawRow(row, cells: cells, colors: colors, cursor: cursor, in: context)
    }, prepare: {
      ghostty_render_state_get(state, GHOSTTY_RENDER_STATE_DATA_COLORS, &colors)
      ghostty_render_state_get(state, GHOSTTY_RENDER_STATE_DATA_CURSOR, &cursor)
      context.setFillColor(self.cgColor(colors.background))
      context.fill(rect)
    })
  }

  private func drawRow(
    _ row: Int, cells: GhosttyRenderStateRowCells, colors: GhosttyRenderStateColors,
    cursor: GhosttyRenderStateCursor, in context: CGContext
  ) {
    var fallbackGlyphs: [Glyph] = []
    var cursorRect = CGRect.zero
    let cursorColor = colors.cursor_has_value ? colors.cursor : colors.foreground
    let top = CGFloat(row) * cellSize.height
    let baseline = top + font.ascender
    var fillStart = 0
    var fillColor = Self.key(colors.background, faint: false)
    var column = 0

    func flushFill(to end: Int) {
      if fillColor != Self.key(colors.background, faint: false), end > fillStart {
        context.setFillColor(cachedColor(fillColor))
        context.fill(CGRect(
          x: CGFloat(fillStart) * cellSize.width, y: top,
          width: CGFloat(end - fillStart) * cellSize.width, height: cellSize.height))
      }
    }

    while ghostty_render_state_row_cells_next(cells) {
      let isCursor = cursor.visible && cursor.viewport_has_value
        && column == Int(cursor.viewport_x) && row == Int(cursor.viewport_y)
      let style = cellStyle(
        cells, colors: colors, blockCursor: isCursor && cursor.visual_style == GHOSTTY_CURSOR_STYLE_BLOCK
          ? cursorColor : nil)
      let flags = style.flags
      let x = CGFloat(column) * cellSize.width
      if isCursor { cursorRect = CGRect(x: x, y: top, width: cellSize.width, height: cellSize.height) }
      let bgKey = Self.key(style.background, faint: false)
      if bgKey != fillColor {
        flushFill(to: column)
        fillStart = column
        fillColor = bgKey
      }
      column += 1
      let fontIndex = (flags.contains(.bold) ? 1 : 0) | (flags.contains(.italic) ? 2 : 0)
      guard !flags.contains(.invisible), let glyph = primaryGlyph(cells, font: fontIndex) else { continue }
      guard glyph != 0 else {
        fallbackGlyphs.append(fallbackGlyph(cells, style: style, font: fontIndex, origin: CGPoint(x: x, y: top)))
        continue
      }
      let colorKey = Self.key(style.foreground, faint: flags.contains(.faint))
      if let last = glyphRuns.last, last.font == fontIndex, last.color == colorKey {
        glyphRuns[glyphRuns.count - 1].count += 1
      } else {
        glyphRuns.append(GlyphRun(font: fontIndex, color: colorKey, start: runGlyphs.count, count: 1))
      }
      runGlyphs.append(glyph)
      // Positions are in text space, which the flipped text matrix also flips.
      runPositions.append(CGPoint(x: x, y: -baseline))
      if !flags.isDisjoint(with: .underline) || flags.contains(.strikethrough) {
        decorations.append(Decoration(flags: flags, font: fontIndex, color: colorKey, origin: CGPoint(x: x, y: baseline)))
      }
    }
    // Every background lands before any text, so a fill never covers a glyph drawn earlier in the row.
    flushFill(to: column)
    drawGlyphRuns(in: context)
    for glyph in fallbackGlyphs where !glyph.text.isEmpty {
      context.saveGState()
      context.clip(to: glyph.rect)
      (glyph.text as NSString).draw(at: glyph.rect.origin, withAttributes: glyph.attributes)
      context.restoreGState()
    }
    drawCursor(cursor.visual_style, rect: cursorRect, color: cursorColor, in: context)
  }

  private struct GlyphRun {
    var font: Int
    var color: UInt32
    var start: Int
    var count: Int
  }

  private struct Decoration {
    var flags: StyleFlags
    var font: Int
    var color: UInt32
    var origin: CGPoint
  }

  private func drawGlyphRuns(in context: CGContext) {
    // NSString drawing for fallback cells leaves its own text matrix behind.
    context.textMatrix = CGAffineTransform(scaleX: 1, y: -1)
    runGlyphs.withUnsafeBufferPointer { glyphs in
      runPositions.withUnsafeBufferPointer { positions in
        guard let glyphs = glyphs.baseAddress, let positions = positions.baseAddress else { return }
        for run in glyphRuns {
          context.setFillColor(cachedColor(run.color))
          CTFontDrawGlyphs(
            styledFonts[run.font] as CTFont, glyphs + run.start, positions + run.start, run.count, context)
        }
      }
    }
    for decoration in decorations {
      drawDecorations(
        decoration.flags, font: decoration.font, color: decoration.color, at: decoration.origin, in: context)
    }
    runGlyphs.removeAll(keepingCapacity: true)
    runPositions.removeAll(keepingCapacity: true)
    glyphRuns.removeAll(keepingCapacity: true)
    decorations.removeAll(keepingCapacity: true)
  }

  private struct CellStyle {
    var flags: StyleFlags
    var foreground: GhosttyColorRgb
    var background: GhosttyColorRgb
  }

  private func cellStyle(
    _ cells: GhosttyRenderStateRowCells, colors: GhosttyRenderStateColors, blockCursor: GhosttyColorRgb?
  ) -> CellStyle {
    var fg = colors.foreground
    var bg = colors.background
    var style = GhosttyStyle()
    ghostty_render_state_row_cells_get(cells, GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_FG_COLOR, &fg)
    ghostty_render_state_row_cells_get(cells, GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_BG_COLOR, &bg)
    ghostty_render_state_row_cells_get(cells, GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_STYLE, &style)
    let flags = StyleFlags(rawValue: style.flags)
    if flags.contains(.inverse) { swap(&fg, &bg) }
    if let blockCursor { return CellStyle(flags: flags, foreground: bg, background: blockCursor) }
    return CellStyle(flags: flags, foreground: fg, background: bg)
  }

  /// nil for a cell without text, 0 when the primary font cannot draw it in one narrow cell.
  private func primaryGlyph(_ cells: GhosttyRenderStateRowCells, font index: Int) -> CGGlyph? {
    var length: UInt32 = 0
    ghostty_render_state_row_cells_get(cells, GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_GRAPHEMES_LEN, &length)
    guard length > 0 else { return nil }
    guard length == 1 else { return 0 }
    var raw = GhosttyCell()
    ghostty_render_state_row_cells_get(cells, GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_RAW, &raw)
    var width = GHOSTTY_CELL_WIDE_NARROW
    ghostty_cell_get(raw, GHOSTTY_CELL_DATA_WIDE, &width)
    guard width == GHOSTTY_CELL_WIDE_NARROW else { return 0 }
    var codepoint: UInt32 = 0
    ghostty_cell_get(raw, GHOSTTY_CELL_DATA_CODEPOINT, &codepoint)
    return glyph(codepoint, font: index)
  }

  private func fallbackGlyph(
    _ cells: GhosttyRenderStateRowCells, style: CellStyle, font index: Int, origin: CGPoint
  ) -> Glyph {
    var rect = CGRect(origin: origin, size: cellSize)
    var text = readGrapheme(cells)
    if cellWidth(cells) == GHOSTTY_CELL_WIDE_WIDE {
      rect.size.width *= 2
    } else if text.unicodeScalars.count == 1 {
      // A symbol in one cell is text. Without the selector iOS draws some as color emoji, which
      // don't fit the cell; Claude Code's bullet is one of them.
      text += "\u{FE0E}"
    }
    return Glyph(
      text: text, rect: rect,
      attributes: glyphAttributes(style.flags, fontIndex: index, foreground: style.foreground))
  }

  private func drawDecorations(
    _ flags: StyleFlags, font index: Int, color: UInt32, at origin: CGPoint, in context: CGContext
  ) {
    let (x, baseline) = (origin.x, origin.y)
    let underline = !flags.isDisjoint(with: .underline)
    guard underline || flags.contains(.strikethrough) else { return }
    let font = styledFonts[index] as CTFont
    let thickness = max(CTFontGetUnderlineThickness(font), 1 / max(gridScale, 1))
    context.setFillColor(cachedColor(color))
    if underline {
      context.fill(CGRect(
        x: x, y: baseline - CTFontGetUnderlinePosition(font), width: cellSize.width, height: thickness))
    }
    if flags.contains(.strikethrough) {
      context.fill(CGRect(
        x: x, y: baseline - CTFontGetXHeight(font) / 2, width: cellSize.width, height: thickness))
    }
  }

  private func glyph(_ codepoint: UInt32, font index: Int) -> CGGlyph {
    if let cached = glyphCache[index][codepoint] { return cached }
    guard codepoint != 0x20, let scalar = Unicode.Scalar(codepoint) else { return 0 }
    var glyphs: [CGGlyph] = [0, 0]
    var units = Array(String(Character(scalar)).utf16)
    let found = CTFontGetGlyphsForCharacters(styledFonts[index] as CTFont, &units, &glyphs, units.count)
    let glyph = found && units.count == 1 ? glyphs[0] : 0
    glyphCache[index][codepoint] = glyph
    return glyph
  }

  private func glyphAttributes(
    _ flags: StyleFlags, fontIndex: Int, foreground: GhosttyColorRgb
  ) -> [NSAttributedString.Key: Any] {
    var attributes: [NSAttributedString.Key: Any] = [
      .font: styledFonts[fontIndex],
      .foregroundColor: UIColor(cgColor: cachedColor(Self.key(foreground, faint: flags.contains(.faint)))),
    ]
    if !flags.isDisjoint(with: .underline) {
      attributes[.underlineStyle] = NSUnderlineStyle.single.rawValue
    }
    if flags.contains(.strikethrough) {
      attributes[.strikethroughStyle] = NSUnderlineStyle.single.rawValue
    }
    return attributes
  }

  private static func key(_ rgb: GhosttyColorRgb, faint: Bool) -> UInt32 {
    UInt32(rgb.r) << 16 | UInt32(rgb.g) << 8 | UInt32(rgb.b) | (faint ? 1 << 24 : 0)
  }

  private func cachedColor(_ key: UInt32) -> CGColor {
    if let color = colorCache[key] { return color }
    let color = UIColor(
      red: CGFloat((key >> 16) & 0xFF) / 255, green: CGFloat((key >> 8) & 0xFF) / 255,
      blue: CGFloat(key & 0xFF) / 255, alpha: key >> 24 != 0 ? 0.6 : 1
    ).cgColor
    if colorCache.count > 512 { colorCache.removeAll() }
    colorCache[key] = color
    return color
  }

  private func cgColor(_ rgb: GhosttyColorRgb) -> CGColor {
    cachedColor(Self.key(rgb, faint: false))
  }

  private func drawCursor(
    _ style: GhosttyCursorStyle, rect: CGRect, color: GhosttyColorRgb, in context: CGContext
  ) {
    guard !rect.isEmpty, style != GHOSTTY_CURSOR_STYLE_BLOCK else { return }
    let color = Self.color(color).cgColor
    context.setFillColor(color)
    switch style {
    case GHOSTTY_CURSOR_STYLE_BAR:
      context.fill(CGRect(x: rect.minX, y: rect.minY, width: 1, height: rect.height))
    case GHOSTTY_CURSOR_STYLE_UNDERLINE:
      context.fill(CGRect(x: rect.minX, y: rect.maxY - 1, width: rect.width, height: 1))
    default:
      context.setStrokeColor(color)
      context.stroke(rect.insetBy(dx: 0.5, dy: 0.5))
    }
  }

  private func visitRows(
    refresh: Bool = true, _ visit: (Int, GhosttyRenderStateRowCells) -> Void, prepare: () -> Void = {}
  ) -> Bool {
    guard let terminal, let state, var iterator, var cells,
      !refresh || ghostty_render_state_update(state, terminal) == GHOSTTY_SUCCESS,
      ghostty_render_state_get(state, GHOSTTY_RENDER_STATE_DATA_ROW_ITERATOR, &iterator) == GHOSTTY_SUCCESS
    else { return false }
    prepare()
    var row = 0
    while ghostty_render_state_row_iterator_next(iterator) {
      guard ghostty_render_state_row_get(iterator, GHOSTTY_RENDER_STATE_ROW_DATA_CELLS, &cells) == GHOSTTY_SUCCESS
      else { return false }
      visit(row, cells)
      row += 1
    }
    return true
  }

  private func readGrapheme(_ cells: GhosttyRenderStateRowCells) -> String {
    func read() -> (GhosttyResult, Int) {
      graphemeBuffer.withUnsafeMutableBufferPointer { bytes in
        var buffer = GhosttyBuffer(ptr: bytes.baseAddress, cap: bytes.count, len: 0)
        let result = ghostty_render_state_row_cells_get(
          cells, GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_GRAPHEMES_UTF8, &buffer)
        return (result, buffer.len)
      }
    }

    var (result, length) = read()
    if result == GHOSTTY_OUT_OF_SPACE, length > graphemeBuffer.count {
      graphemeBuffer = [UInt8](repeating: 0, count: length)
      (result, length) = read()
    }
    guard result == GHOSTTY_SUCCESS else { return "" }
    return String(bytes: graphemeBuffer.prefix(length), encoding: .utf8) ?? ""
  }

  private func cellWidth(_ cells: GhosttyRenderStateRowCells) -> GhosttyCellWide {
    var raw = GhosttyCell()
    var width = GHOSTTY_CELL_WIDE_NARROW
    if ghostty_render_state_row_cells_get(cells, GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_RAW, &raw) == GHOSTTY_SUCCESS {
      ghostty_cell_get(raw, GHOSTTY_CELL_DATA_WIDE, &width)
    }
    return width
  }

  private func isWideSpacer(_ cells: GhosttyRenderStateRowCells) -> Bool {
    let width = cellWidth(cells)
    return width == GHOSTTY_CELL_WIDE_SPACER_TAIL || width == GHOSTTY_CELL_WIDE_SPACER_HEAD
  }

  private static func rgb(_ text: String) -> GhosttyColorRgb? {
    let hex = text.trimmingCharacters(in: CharacterSet.whitespaces.union(CharacterSet(charactersIn: "#")))
    guard hex.count == 6, let bits = UInt32(hex, radix: 16) else { return nil }
    return GhosttyColorRgb(
      r: UInt8(truncatingIfNeeded: bits >> 16),
      g: UInt8(truncatingIfNeeded: bits >> 8),
      b: UInt8(truncatingIfNeeded: bits))
  }

  private static func color(_ rgb: GhosttyColorRgb) -> UIColor {
    UIColor(red: CGFloat(rgb.r) / 255, green: CGFloat(rgb.g) / 255, blue: CGFloat(rgb.b) / 255, alpha: 1)
  }
}
