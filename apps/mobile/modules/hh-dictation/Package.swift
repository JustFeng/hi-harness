// swift-tools-version: 5.9
import PackageDescription

// Exercise native audio on an iOS simulator without bootstrapping the Expo bridge.
let package = Package(
  name: "HhSpeech",
  platforms: [.iOS(.v15)],
  products: [.library(name: "HhSpeech", targets: ["HhSpeech"])],
  targets: [
    .target(name: "HhSpeech", path: "ios", exclude: ["HhDictationModule.swift", "HhDictation.podspec"]),
    .testTarget(name: "HhSpeechTests", dependencies: ["HhSpeech"], path: "tests"),
  ]
)
