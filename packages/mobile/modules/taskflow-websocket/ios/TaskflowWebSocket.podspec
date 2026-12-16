# Ported from pingdotgg/t3code@8f52da1d59d9f786251ff0bb2812e632a41fcfde,
# apps/mobile/modules/t3-web-socket/ios/T3WebSocket.podspec. MIT, Copyright (c) 2026 T3 Tools Inc.
Pod::Spec.new do |s|
  s.name = 'TaskflowWebSocket'
  s.version = '1.0.0'
  s.summary = 'URLSession WebSocket client for Taskflow mobile.'
  s.description = 'Dials the Taskflow backend through URLSessionWebSocketTask: a 128 MiB message limit, permessage-deflate when the server offers it, and no dev-client URLProtocol interception.'
  s.author = 'Taskflow'
  s.homepage = 'https://github.com/kuindji/taskflow'
  s.license = { :type => 'MIT' }
  s.platform = :ios, '18.0'
  s.source = { :path => '.' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '*.swift'
end
