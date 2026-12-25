Pod::Spec.new do |s|
  s.name = 'TaskflowTileBackground'
  s.version = '1.0.0'
  s.summary = 'The tile behind the chats of the Taskflow app.'
  s.description = 'A view that paints a colour with a very faint repeating tile on it (ported from BearingKind).'
  s.author = 'Taskflow'
  s.homepage = 'https://github.com/kuindji/taskflow'
  s.license = { :type => 'MIT' }
  s.platform = :ios, '18.0'
  s.source = { :path => '.' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.resource_bundles = { 'TaskflowTileBackgroundImages' => ['images/*.png'] }
  s.source_files = '*.swift'
end
