import Foundation
import CoreImage
import IOSurface
import ObjectiveC
import Darwin

@objc protocol SimDeviceIOPortInterface {
    var descriptor: AnyObject? { get }
    var ioPortClass: UInt16 { get }
    var portIdentifier: String? { get }
}

@objc protocol SimDisplayDescriptorState {
    var displayClass: UInt16 { get }
    var defaultWidthForDisplay: UInt32 { get }
    var defaultHeightForDisplay: UInt32 { get }
}

@objc protocol SimDisplayIOSurfaceRenderable {
    var framebufferSurface: AnyObject? { get }
}

@objc protocol SimScreenPropertiesInfo {
    var screenID: UInt32 { get }
    var screenType: Int { get }
}

// MARK: - CLI Args

var udidStr = ""
var maxDim: CGFloat = 960.0
var fps: Double = 30.0
var quality: CGFloat = 0.8

var argIdx = 1
let args = CommandLine.arguments
while argIdx < args.count {
    let arg = args[argIdx]
    if arg == "--max-dim", argIdx + 1 < args.count {
        if let v = Double(args[argIdx + 1]), v >= 120 { maxDim = CGFloat(v) }
        argIdx += 2
    } else if arg == "--fps", argIdx + 1 < args.count {
        if let v = Double(args[argIdx + 1]), v >= 1, v <= 60 { fps = v }
        argIdx += 2
    } else if arg == "--quality", argIdx + 1 < args.count {
        if let v = Double(args[argIdx + 1]), v > 0.1, v <= 1.0 { quality = CGFloat(v) }
        argIdx += 2
    } else if udidStr.isEmpty {
        udidStr = arg
        argIdx += 1
    } else {
        argIdx += 1
    }
}

guard !udidStr.isEmpty, let udid = UUID(uuidString: udidStr) else {
    fputs("Usage: taskflow-sim-ios <UDID> [--max-dim 960] [--fps 30] [--quality 0.8]\n", stderr)
    exit(2)
}

// MARK: - Framed Stdout Writer (TFSM)

let stdoutLock = NSLock()

func writeAll(_ fd: Int32, _ data: Data) -> Bool {
    return data.withUnsafeBytes { rawBuf -> Bool in
        guard let base = rawBuf.baseAddress else { return true }
        var written = 0
        let total = rawBuf.count
        while written < total {
            let n = Darwin.write(fd, base.advanced(by: written), total - written)
            if n > 0 {
                written += n
            } else if n < 0 && errno == EINTR {
                continue
            } else {
                return false
            }
        }
        return true
    }
}

func emitPacket(kind: UInt8, width: UInt32, height: UInt32, payload: Data) {
    var header = Data(capacity: 17)
    header.append(contentsOf: [0x54, 0x46, 0x53, 0x4D]) // "TFSM"
    header.append(kind)
    var wBE = width.bigEndian
    var hBE = height.bigEndian
    var lBE = UInt32(payload.count).bigEndian
    withUnsafeBytes(of: &wBE) { header.append(contentsOf: $0) }
    withUnsafeBytes(of: &hBE) { header.append(contentsOf: $0) }
    withUnsafeBytes(of: &lBE) { header.append(contentsOf: $0) }

    stdoutLock.lock()
    defer { stdoutLock.unlock() }
    if !writeAll(STDOUT_FILENO, header) || !writeAll(STDOUT_FILENO, payload) {
        _exit(0)
    }
}

func emitEvent(_ dict: [String: Any]) {
    if let data = try? JSONSerialization.data(withJSONObject: dict) {
        emitPacket(kind: 1, width: 0, height: 0, payload: data)
    }
}

func failAndExit(_ message: String, code: Int32 = 1) -> Never {
    fputs("taskflow-sim-ios: \(message)\n", stderr)
    emitEvent(["type": "error", "message": message])
    exit(code)
}

// MARK: - Dynamic Framework Loading

func resolveDeveloperDir() -> String {
    if let env = ProcessInfo.processInfo.environment["DEVELOPER_DIR"], !env.isEmpty {
        return env
    }
    let proc = Process()
    proc.executableURL = URL(fileURLWithPath: "/usr/bin/xcode-select")
    proc.arguments = ["-p"]
    let pipe = Pipe()
    proc.standardOutput = pipe
    proc.standardError = FileHandle.nullDevice
    if (try? proc.run()) != nil {
        proc.waitUntilExit()
        if proc.terminationStatus == 0 {
            let out = String(data: pipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8)?
                .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            if !out.isEmpty { return out }
        }
    }
    return "/Applications/Xcode.app/Contents/Developer"
}

func openFramework(_ paths: [String], name: String) -> UnsafeMutableRawPointer {
    var lastErr = "not found"
    for path in paths {
        if let h = dlopen(path, RTLD_NOW) {
            return h
        }
        if let e = dlerror() {
            lastErr = String(cString: e)
        }
    }
    failAndExit("Failed to load \(name): \(lastErr)")
}

let devDir = resolveDeveloperDir()
_ = openFramework([
    "/Library/Developer/PrivateFrameworks/CoreSimulator.framework/CoreSimulator",
    "\(devDir)/Library/PrivateFrameworks/CoreSimulator.framework/CoreSimulator"
], name: "CoreSimulator.framework")

let simKit = openFramework([
    "\(devDir)/../SharedFrameworks/SimulatorKit.framework/SimulatorKit",
    "\(devDir)/Library/PrivateFrameworks/SimulatorKit.framework/SimulatorKit"
], name: "SimulatorKit.framework")

typealias ButtonFn = @convention(c) (UInt32, UInt32, UInt32) -> UnsafeMutableRawPointer?
typealias HidArbitraryFn = @convention(c) (UInt32, UInt32, UInt32, UInt32) -> UnsafeMutableRawPointer?
typealias MouseFn = @convention(c) (UnsafePointer<CGPoint>?, UnsafePointer<CGPoint>?, UInt32, UInt, CGSize, UInt32) -> UnsafeMutableRawPointer?
typealias KeyFn = @convention(c) (UInt32, UInt32) -> UnsafeMutableRawPointer?

guard let buttonSym = dlsym(simKit, "IndigoHIDMessageForButton"),
      let mouseSym = dlsym(simKit, "IndigoHIDMessageForMouseNSEvent"),
      let keySym = dlsym(simKit, "IndigoHIDMessageForKeyboardArbitrary") else {
    failAndExit("Missing IndigoHID symbols in SimulatorKit.framework")
}

let buttonFn = unsafeBitCast(buttonSym, to: ButtonFn.self)
let hidArbitraryFn: HidArbitraryFn? = dlsym(simKit, "IndigoHIDMessageForHIDArbitrary").map {
    unsafeBitCast($0, to: HidArbitraryFn.self)
}
let mouseFn = unsafeBitCast(mouseSym, to: MouseFn.self)
let keyFn = unsafeBitCast(keySym, to: KeyFn.self)

// MARK: - CoreSimulator Lookup

guard let ctxClass: AnyClass = NSClassFromString("SimServiceContext") else {
    failAndExit("SimServiceContext class unavailable")
}
typealias SharedCtxFn = @convention(c) (AnyObject, Selector, NSString, UnsafeMutablePointer<NSError?>?) -> AnyObject?
let sharedSel = NSSelectorFromString("sharedServiceContextForDeveloperDir:error:")
let sharedImp = unsafeBitCast(class_getMethodImplementation(object_getClass(ctxClass), sharedSel), to: SharedCtxFn.self)
var nsErr: NSError? = nil
guard let ctx = sharedImp(ctxClass, sharedSel, devDir as NSString, &nsErr) else {
    failAndExit("sharedServiceContext failed: \(nsErr?.localizedDescription ?? "unknown")")
}

typealias DefaultSetFn = @convention(c) (AnyObject, Selector, UnsafeMutablePointer<NSError?>?) -> AnyObject?
let setSel = NSSelectorFromString("defaultDeviceSetWithError:")
let setImp = unsafeBitCast(class_getMethodImplementation(type(of: ctx), setSel), to: DefaultSetFn.self)
guard let deviceSet = setImp(ctx, setSel, &nsErr) else {
    failAndExit("defaultDeviceSet failed: \(nsErr?.localizedDescription ?? "unknown")")
}

guard let devicesByUDID = deviceSet.value(forKey: "devicesByUDID") as? [UUID: NSObject],
      let device = devicesByUDID[udid] else {
    failAndExit("Simulator \(udidStr) not found")
}

func deviceState() -> UInt64 {
    return (device.value(forKey: "state") as? NSNumber)?.uint64Value ?? 0
}

guard deviceState() == 3 else {
    failAndExit("Simulator \(udidStr) is not booted (state=\(deviceState()))")
}

let fbSel = NSSelectorFromString("framebufferSurface")
let stateSel = NSSelectorFromString("state")
let dispClassSel = NSSelectorFromString("displayClass")
let screenPropsSel = NSSelectorFromString("screenProperties")
let screenIDSel = NSSelectorFromString("screenID")
let screenTypeSel = NSSelectorFromString("screenType")

func resolveTouchTarget(from descriptor: AnyObject?) -> UInt32 {
    if let desc = descriptor,
       desc.responds(to: screenPropsSel),
       let props = desc.perform(screenPropsSel)?.takeUnretainedValue(),
       props.responds(to: screenIDSel),
       props.responds(to: screenTypeSel) {
        let info = unsafeBitCast(props, to: SimScreenPropertiesInfo.self)
        if info.screenType == 1 || info.screenType == 2 {
            return 0x1
        }
        return 0x4000_0000 | info.screenID
    }
    return 0x32
}

let touchTargetLock = NSLock()
var _touchTarget: UInt32 = 0x32

@Sendable
func getTouchTarget() -> UInt32 {
    touchTargetLock.lock()
    defer { touchTargetLock.unlock() }
    return _touchTarget
}

@Sendable
func setTouchTarget(_ value: UInt32) {
    touchTargetLock.lock()
    _touchTarget = value
    touchTargetLock.unlock()
}

func findDisplayDescriptor() -> SimDisplayIOSurfaceRenderable? {
    guard let io = device.value(forKey: "io") as? NSObject,
          let ports = io.value(forKey: "ioPorts") as? [AnyObject] else {
        return nil
    }
    var fallback: AnyObject? = nil
    for p in ports {
        let port = unsafeBitCast(p, to: SimDeviceIOPortInterface.self)
        guard let desc = port.descriptor else { continue }
        guard (desc as AnyObject).responds(to: fbSel) else { continue }
        if fallback == nil { fallback = desc }
        if port.portIdentifier == "com.apple.framebuffer.display",
           desc.responds(to: stateSel),
           let st = desc.perform(stateSel)?.takeUnretainedValue(),
           st.responds(to: dispClassSel) {
            let stTyped = unsafeBitCast(st, to: SimDisplayDescriptorState.self)
            if stTyped.displayClass == 0 {
                setTouchTarget(resolveTouchTarget(from: desc))
                return unsafeBitCast(desc, to: SimDisplayIOSurfaceRenderable.self)
            }
        }
    }
    if let fb = fallback {
        setTouchTarget(resolveTouchTarget(from: fb))
        return unsafeBitCast(fb, to: SimDisplayIOSurfaceRenderable.self)
    }
    return nil
}

// MARK: - HID Client

guard let hidClass: AnyClass = NSClassFromString("SimulatorKit.SimDeviceLegacyHIDClient") else {
    failAndExit("SimDeviceLegacyHIDClient class unavailable")
}
typealias AllocFn = @convention(c) (AnyObject, Selector) -> AnyObject
let allocSel = NSSelectorFromString("alloc")
let allocImp = unsafeBitCast(class_getMethodImplementation(object_getClass(hidClass), allocSel), to: AllocFn.self)
let rawHid = allocImp(hidClass, allocSel)

typealias InitHidFn = @convention(c) (AnyObject, Selector, NSObject, UnsafeMutablePointer<NSError?>?) -> AnyObject?
let initHidSel = NSSelectorFromString("initWithDevice:error:")
let initHidImp = unsafeBitCast(class_getMethodImplementation(hidClass, initHidSel), to: InitHidFn.self)
guard let hidClient = initHidImp(rawHid, initHidSel, device, &nsErr) else {
    failAndExit("SimDeviceLegacyHIDClient init failed: \(nsErr?.localizedDescription ?? "unknown")")
}

typealias SendHidFn = @convention(c) (AnyObject, Selector, UnsafeMutableRawPointer, Bool, DispatchQueue?, (@convention(block) (NSError?) -> Void)?) -> Void
let sendSel = NSSelectorFromString("sendWithMessage:freeWhenDone:completionQueue:completion:")
let sendImp = unsafeBitCast(class_getMethodImplementation(type(of: hidClient), sendSel), to: SendHidFn.self)
let hidQueue = DispatchQueue(label: "com.taskflow.sim.ios.hid")

@Sendable
func sendHID(_ msg: UnsafeMutableRawPointer?) {
    guard let msg = msg else { return }
    sendImp(hidClient, sendSel, msg, true, hidQueue) { err in
        if let err = err {
            fputs("taskflow-sim-ios: HID send error: \(err.localizedDescription)\n", stderr)
        }
    }
}

let unitScreenSize = CGSize(width: 1.0, height: 1.0)

func sendTouch(action: String, x: Double, y: Double) {
    let cx = min(max(x, 0.0), 1.0)
    let cy = min(max(y, 0.0), 1.0)
    var pt = CGPoint(x: cx, y: cy)
    let eventType: UInt
    switch action {
    case "down": eventType = 1
    case "move": eventType = 6
    case "up": eventType = 2
    default: return
    }
    sendHID(mouseFn(&pt, nil, getTouchTarget(), eventType, unitScreenSize, 0))
}

func sendButton(_ name: String) {
    switch name {
    case "home":
        sendHID(buttonFn(0, 1, 0x32))
        usleep(50_000)
        sendHID(buttonFn(0, 2, 0x32))
    case "lock":
        sendHID(buttonFn(1, 1, 0x33))
        usleep(50_000)
        sendHID(buttonFn(1, 2, 0x33))
    case "volume-up":
        if let arb = hidArbitraryFn {
            sendHID(arb(0x33, 0x0c, 0xE9, 1))
            usleep(50_000)
            sendHID(arb(0x33, 0x0c, 0xE9, 2))
        } else {
            sendHID(buttonFn(2, 1, 0x32))
            usleep(50_000)
            sendHID(buttonFn(2, 2, 0x32))
        }
    case "volume-down":
        if let arb = hidArbitraryFn {
            sendHID(arb(0x33, 0x0c, 0xEA, 1))
            usleep(50_000)
            sendHID(arb(0x33, 0x0c, 0xEA, 2))
        } else {
            sendHID(buttonFn(3, 1, 0x32))
            usleep(50_000)
            sendHID(buttonFn(3, 2, 0x32))
        }
    default:
        return
    }
}

func sendKey(usage: UInt32, down: Bool) {
    guard let msg = keyFn(usage, down ? 1 : 2) else { return }
    // SimulatorKit sets IndigoButtonEvent.target (offset 0x38) to 0x64 (hardware keyboard),
    // which headless boots without Simulator.app/DeviceHub ignore. Routing to 0x32 delivers
    // key events reliably to the active text field.
    msg.advanced(by: 0x38).storeBytes(of: UInt32(0x32), as: UInt32.self)
    sendHID(msg)
}

let asciiToHid: [Character: (UInt32, Bool)] = [
    "a": (0x04, false), "b": (0x05, false), "c": (0x06, false), "d": (0x07, false),
    "e": (0x08, false), "f": (0x09, false), "g": (0x0A, false), "h": (0x0B, false),
    "i": (0x0C, false), "j": (0x0D, false), "k": (0x0E, false), "l": (0x0F, false),
    "m": (0x10, false), "n": (0x11, false), "o": (0x12, false), "p": (0x13, false),
    "q": (0x14, false), "r": (0x15, false), "s": (0x16, false), "t": (0x17, false),
    "u": (0x18, false), "v": (0x19, false), "w": (0x1A, false), "x": (0x1B, false),
    "y": (0x1C, false), "z": (0x1D, false),
    "A": (0x04, true), "B": (0x05, true), "C": (0x06, true), "D": (0x07, true),
    "E": (0x08, true), "F": (0x09, true), "G": (0x0A, true), "H": (0x0B, true),
    "I": (0x0C, true), "J": (0x0D, true), "K": (0x0E, true), "L": (0x0F, true),
    "M": (0x10, true), "N": (0x11, true), "O": (0x12, true), "P": (0x13, true),
    "Q": (0x14, true), "R": (0x15, true), "S": (0x16, true), "T": (0x17, true),
    "U": (0x18, true), "V": (0x19, true), "W": (0x1A, true), "X": (0x1B, true),
    "Y": (0x1C, true), "Z": (0x1D, true),
    "1": (0x1E, false), "2": (0x1F, false), "3": (0x20, false), "4": (0x21, false),
    "5": (0x22, false), "6": (0x23, false), "7": (0x24, false), "8": (0x25, false),
    "9": (0x26, false), "0": (0x27, false),
    "!": (0x1E, true), "@": (0x1F, true), "#": (0x20, true), "$": (0x21, true),
    "%": (0x22, true), "^": (0x23, true), "&": (0x24, true), "*": (0x25, true),
    "(": (0x26, true), ")": (0x27, true),
    "\n": (0x28, false), "\t": (0x2B, false), " ": (0x2C, false),
    "-": (0x2D, false), "_": (0x2D, true), "=": (0x2E, false), "+": (0x2E, true),
    "[": (0x2F, false), "{": (0x2F, true), "]": (0x30, false), "}": (0x30, true),
    "\\": (0x31, false), "|": (0x31, true), ";": (0x33, false), ":": (0x33, true),
    "'": (0x34, false), "\"": (0x34, true), "`": (0x35, false), "~": (0x35, true),
    ",": (0x36, false), "<": (0x36, true), ".": (0x37, false), ">": (0x37, true),
    "/": (0x38, false), "?": (0x38, true),
]

@Sendable
func pasteAndInsert(_ text: String) {
    let proc = Process()
    proc.executableURL = URL(fileURLWithPath: "/usr/bin/xcrun")
    proc.arguments = ["simctl", "pbcopy", udidStr]
    let pipe = Pipe()
    proc.standardInput = pipe
    proc.standardOutput = FileHandle.nullDevice
    proc.standardError = FileHandle.nullDevice
    if (try? proc.run()) != nil {
        if let data = text.data(using: .utf8) {
            pipe.fileHandleForWriting.write(data)
        }
        try? pipe.fileHandleForWriting.close()
        proc.waitUntilExit()
        if proc.terminationStatus == 0 {
            sendKey(usage: 0xE3, down: true) // Left GUI (Cmd)
            usleep(15_000)
            sendKey(usage: 0x19, down: true) // V
            usleep(15_000)
            sendKey(usage: 0x19, down: false)
            usleep(15_000)
            sendKey(usage: 0xE3, down: false)
        }
    }
}

func sendText(_ text: String) {
    let allAscii = text.allSatisfy { asciiToHid[$0] != nil }
    if !allAscii {
        pasteAndInsert(text)
        return
    }
    for ch in text {
        guard let (usage, shifted) = asciiToHid[ch] else { continue }
        if shifted {
            sendKey(usage: 0xE1, down: true)
            usleep(8_000)
        }
        sendKey(usage: usage, down: true)
        usleep(8_000)
        sendKey(usage: usage, down: false)
        if shifted {
            usleep(8_000)
            sendKey(usage: 0xE1, down: false)
        }
        usleep(8_000)
    }
}

func sendScroll(x: Double, y: Double, deltaX: Double, deltaY: Double) {
    let scale = 0.0012
    let dx = min(max(-deltaX * scale, -0.35), 0.35)
    let dy = min(max(-deltaY * scale, -0.35), 0.35)
    if abs(dx) < 0.002 && abs(dy) < 0.002 { return }
    let steps = 5
    sendTouch(action: "down", x: x, y: y)
    for step in 1...steps {
        let t = Double(step) / Double(steps)
        usleep(18_000)
        sendTouch(action: "move", x: x + dx * t, y: y + dy * t)
    }
    usleep(18_000)
    sendTouch(action: "up", x: x + dx, y: y + dy)
}

// MARK: - Frame Loop

let ciContext = CIContext(options: [.useSoftwareRenderer: false])
let colorSpace = CGColorSpaceCreateDeviceRGB()
let frameQueue = DispatchQueue(label: "com.taskflow.sim.ios.frames")

var displayRenderable: SimDisplayIOSurfaceRenderable? = findDisplayDescriptor()
var hasEmittedReady = false
let startTime = CFAbsoluteTimeGetCurrent()
var surfaceMissingSince: CFAbsoluteTime? = nil
var lastSurfaceId: IOSurfaceID = 0
var lastSeed: UInt32 = 0
var lastWidth = 0
var lastHeight = 0

func encodeFrame(_ surface: IOSurface) -> (Data, UInt32, UInt32)? {
    let origW = CGFloat(IOSurfaceGetWidth(surface))
    let origH = CGFloat(IOSurfaceGetHeight(surface))
    guard origW > 0, origH > 0 else { return nil }
    var img = CIImage(ioSurface: surface)
    let longest = max(origW, origH)
    var outW = origW
    var outH = origH
    if longest > maxDim {
        let scale = maxDim / longest
        img = img.transformed(by: CGAffineTransform(scaleX: scale, y: scale))
        outW = (origW * scale).rounded()
        outH = (origH * scale).rounded()
    }
    guard let jpg = ciContext.jpegRepresentation(
        of: img,
        colorSpace: colorSpace,
        options: [kCGImageDestinationLossyCompressionQuality as CIImageRepresentationOption: quality]
    ) else {
        return nil
    }
    return (jpg, UInt32(max(1, Int(outW))), UInt32(max(1, Int(outH))))
}

let timer = DispatchSource.makeTimerSource(queue: frameQueue)
let intervalNs = UInt64((1.0 / fps) * 1_000_000_000.0)
timer.schedule(deadline: .now(), repeating: .nanoseconds(Int(intervalNs)))
timer.setEventHandler {
    autoreleasepool {
        if deviceState() != 3 {
            emitEvent(["type": "closed"])
            exit(0)
        }

        if displayRenderable == nil {
            displayRenderable = findDisplayDescriptor()
        }

        var rawSurf = displayRenderable?.framebufferSurface
        if rawSurf == nil {
            displayRenderable = findDisplayDescriptor()
            rawSurf = displayRenderable?.framebufferSurface
        }

        let now = CFAbsoluteTimeGetCurrent()
        guard let sObj = rawSurf else {
            if !hasEmittedReady {
                if now - startTime > 15.0 {
                    failAndExit("Timed out waiting for simulator display surface")
                }
            } else {
                if surfaceMissingSince == nil { surfaceMissingSince = now }
                if let since = surfaceMissingSince, now - since > 10.0 {
                    failAndExit("Display surface lost")
                }
            }
            return
        }
        surfaceMissingSince = nil

        let surf = unsafeBitCast(sObj, to: IOSurface.self)
        let sid = IOSurfaceGetID(surf)
        let seed = IOSurfaceGetSeed(surf)
        let w = IOSurfaceGetWidth(surf)
        let h = IOSurfaceGetHeight(surf)

        if hasEmittedReady && sid == lastSurfaceId && seed == lastSeed && w == lastWidth && h == lastHeight {
            return
        }

        guard let (jpg, outW, outH) = encodeFrame(surf) else { return }

        lastSurfaceId = sid
        lastSeed = seed
        lastWidth = w
        lastHeight = h

        if !hasEmittedReady {
            hasEmittedReady = true
            emitEvent(["type": "ready", "width": Int(outW), "height": Int(outH)])
        }
        emitPacket(kind: 0, width: outW, height: outH, payload: jpg)
    }
}
timer.resume()

// MARK: - Signals & Stdin Input Loop

signal(SIGTERM, SIG_IGN)
signal(SIGINT, SIG_IGN)
signal(SIGPIPE, SIG_IGN)

let termSrc = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .global())
termSrc.setEventHandler { exit(0) }
termSrc.resume()

let intSrc = DispatchSource.makeSignalSource(signal: SIGINT, queue: .global())
intSrc.setEventHandler { exit(0) }
intSrc.resume()

let inputQueue = DispatchQueue(label: "com.taskflow.sim.ios.stdin")
inputQueue.async {
    while let line = readLine(strippingNewline: true) {
        if line.isEmpty { continue }
        guard let data = line.data(using: .utf8),
              let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let type = obj["type"] as? String else {
            continue
        }
        switch type {
        case "touch":
            if let action = obj["action"] as? String,
               let x = (obj["x"] as? NSNumber)?.doubleValue,
               let y = (obj["y"] as? NSNumber)?.doubleValue {
                sendTouch(action: action, x: x, y: y)
            }
        case "scroll":
            if let x = (obj["x"] as? NSNumber)?.doubleValue,
               let y = (obj["y"] as? NSNumber)?.doubleValue,
               let dx = (obj["deltaX"] as? NSNumber)?.doubleValue,
               let dy = (obj["deltaY"] as? NSNumber)?.doubleValue {
                sendScroll(x: x, y: y, deltaX: dx, deltaY: dy)
            }
        case "button":
            if let btn = obj["button"] as? String {
                sendButton(btn)
            }
        case "key":
            if let action = obj["action"] as? String,
               let usage = obj["usage"] as? Int, usage > 0 {
                sendKey(usage: UInt32(usage), down: action == "down")
            }
        case "text":
            if let text = obj["text"] as? String, !text.isEmpty {
                sendText(text)
            }
        default:
            break
        }
    }
    // EOF on stdin -> exit cleanly
    exit(0)
}

dispatchMain()
