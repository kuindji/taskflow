# Ported from pingdotgg/t3code@9b5a8d8c6ef00f06512358235f32dc091738a057,
# apps/mobile/modules/t3-terminal/T3TerminalNative.podspec. MIT, Copyright (c) 2026 T3 Tools Inc.
Pod::Spec.new do |s|
  s.name = 'TaskflowTerminal'
  s.version = '1.0.0'
  s.summary = 'The terminal view of the Taskflow app.'
  s.description = 'Draws a terminal with libghostty-vt and UIKit, and takes typing, hardware keys, scrolling, paste and text selection.'
  s.author = 'Taskflow'
  s.homepage = 'https://github.com/kuindji/taskflow'
  s.license = { :type => 'MIT' }
  s.platform = :ios, '18.0'
  s.source = { :path => '.' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.frameworks = 'UIKit', 'CoreText'
  s.source_files = '*.swift'
  # Downloaded by scripts/fetch-ghostty.ts.
  s.vendored_frameworks = 'Vendor/ghostty-vt.xcframework'
  # libghostty-vt has no x86_64 simulator slice.
  s.pod_target_xcconfig = { 'EXCLUDED_ARCHS[sdk=iphonesimulator*]' => 'x86_64' }
  s.user_target_xcconfig = { 'EXCLUDED_ARCHS[sdk=iphonesimulator*]' => 'x86_64' }
end
