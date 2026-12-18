Pod::Spec.new do |s|
  s.name = 'TaskflowMediaViewer'
  s.version = '1.0.0'
  s.summary = 'Bounded image thumbnails and the media viewer for Taskflow chats.'
  s.description = 'Makes chat image thumbnails with ImageIO without a full decode, and presents the full-screen image viewer (ported from t3code), Quick Look, the video player, Save to Photos and Share.'
  s.author = 'Taskflow'
  s.homepage = 'https://github.com/kuindji/taskflow'
  s.license = { :type => 'MIT' }
  s.platform = :ios, '18.0'
  s.source = { :path => '.' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.frameworks = 'AVKit', 'Photos', 'QuickLook'
  s.source_files = '*.swift'
end
