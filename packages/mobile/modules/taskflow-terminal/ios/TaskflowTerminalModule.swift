// Ported from pingdotgg/t3code@9b5a8d8c6ef00f06512358235f32dc091738a057,
// apps/mobile/modules/t3-terminal/ios/T3TerminalModule.swift.
// Copyright (c) 2026 T3 Tools Inc. MIT License; see THIRD_PARTY_LICENSES.md.

import ExpoModulesCore

struct TerminalTheme: Record, Equatable {
  @Field var background: String = "#000000"
  @Field var foreground: String = "#ffffff"
  @Field var cursor: String = "#ffffff"
  /// The 16 ANSI colors, in order.
  @Field var palette: [String] = []

  static func == (lhs: TerminalTheme, rhs: TerminalTheme) -> Bool {
    lhs.background == rhs.background && lhs.foreground == rhs.foreground
      && lhs.cursor == rhs.cursor && lhs.palette == rhs.palette
  }
}

public final class TaskflowTerminalModule: Module {
  public func definition() -> ModuleDefinition {
    Name("TaskflowTerminal")

    View(TaskflowTerminalView.self) {
      Events("onReady", "onInput", "onPaste", "onSize", "onHardwareKeyboard")

      // All of them run on the main thread, in the order JavaScript called them.
      AsyncFunction("writeOutput") {
        (view: TaskflowTerminalView, data: String, reset: Bool, promise: Promise) in
        view.enqueue(.write(Data(data.utf8), reset: reset), promise: promise)
      }

      AsyncFunction("setGrid") {
        (view: TaskflowTerminalView, cols: Int, rows: Int, promise: Promise) in
        view.enqueue(.grid(TerminalGrid(cols: cols, rows: rows)), promise: promise)
      }

      AsyncFunction("resetInput") { (view: TaskflowTerminalView) in
        view.resetInputField()
      }

      AsyncFunction("dismissKeyboard") { (view: TaskflowTerminalView) in
        view.dismissKeyboard()
      }

      AsyncFunction("isBracketedPaste") { (view: TaskflowTerminalView) -> Bool in
        view.isBracketedPaste
      }

      Prop("terminalKey") { (view: TaskflowTerminalView, value: String) in view.terminalKey = value }
      Prop("fontSize") { (view: TaskflowTerminalView, value: Double) in view.fontSize = CGFloat(value) }
      Prop("fontFamily") { (view: TaskflowTerminalView, value: String) in view.fontFamily = value }
      Prop("theme") { (view: TaskflowTerminalView, value: TerminalTheme) in view.theme = value }
      Prop("readOnly") { (view: TaskflowTerminalView, value: Bool) in view.readOnly = value }
      Prop("focusRequest") { (view: TaskflowTerminalView, value: Double) in view.focusRequest = value }
    }
  }
}
