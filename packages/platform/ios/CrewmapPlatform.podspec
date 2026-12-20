require 'json'

package = JSON.parse(File.read(File.join(__dir__, '..', 'package.json')))

Pod::Spec.new do |s|
  s.name             = 'CrewmapPlatform'
  s.version          = package['version'] || '0.1.0'
  s.summary          = 'CrewMap native iOS platform helpers (CoreMotion, lock state, photo compression).'
  s.description      = 'CrewMap native iOS platform module for hardware motion activity, lock state, and HEIC/JPEG photo compression.'
  s.license          = 'MIT'
  s.author           = 'CrewMap'
  s.homepage         = 'https://github.com/AAdrenallen/crewmap-public'
  s.platforms        = { :ios => '16.4' }
  s.swift_version    = '5.9'
  s.source           = { :git => 'https://github.com/AAdrenallen/crewmap-public.git' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.frameworks       = 'CoreMotion', 'CryptoKit', 'ImageIO', 'MediaPlayer', 'UIKit'

  s.source_files     = '**/*.{h,m,swift}'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
