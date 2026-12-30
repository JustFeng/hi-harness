import ActivityKit
import AppIntents
import SwiftUI
import WidgetKit

@main
struct SharingWidgets: WidgetBundle {
  var body: some Widget {
    SharingWidget()
    if #available(iOS 18.0, *) {
      PauseControl()
      ResumeControl()
      StopControl()
    }
  }
}

private func label(_ english: String, _ chinese: String) -> String {
  Locale.preferredLanguages.first?.hasPrefix("zh") == true ? chinese : english
}

private extension SharingAttributes.ContentState {
  var title: String {
    if pending { return label("Pending", "等待确认") }
    switch phase {
    case .running: return label("Sharing", "共享中")
    case .paused: return label("Paused", "已暂停")
    case .takeover: return label("Manual", "已接管")
    case .stopped: return label("Sharing stopped", "共享已停止")
    }
  }

  var link: String {
    if !connected { return label("BLE offline", "BLE 未连接") }
    return estop ? label("BLE stopped", "BLE 已急停") : label("BLE connected", "BLE 已连接")
  }

  var symbol: String {
    if pending { return "hourglass" }
    switch phase {
    case .running: return "rectangle.inset.filled.and.person.filled"
    case .paused: return "pause.circle"
    case .takeover: return "hand.raised"
    case .stopped: return "stop.circle"
    }
  }
}

private struct SharingWidget: Widget {
  private func actions(_ state: SharingAttributes.ContentState) -> some View {
    HStack(spacing: 6) {
      if !state.pending {
        if state.phase == .running {
          Button(intent: PauseSharing()) { Label(label("Pause", "暂停"), systemImage: "pause.fill") }
        } else {
          Button(intent: ResumeSharing()) { Label(label("Resume", "恢复"), systemImage: "play.fill") }
        }
        if state.phase != .takeover {
          Button(intent: TakeOverSharing()) {
            Label(label("Take over", "临时接管"), systemImage: "hand.raised.fill")
          }
        }
      }
      Button(intent: StopSharing()) {
        Label(state.pending ? label("Cancel", "取消") : label("Stop sharing", "停止共享"),
              systemImage: "stop.fill")
      }.tint(.red)
    }
    .buttonStyle(.bordered)
    .font(.subheadline.weight(.medium))
    .lineLimit(1)
    .minimumScaleFactor(0.75)
  }

  var body: some WidgetConfiguration {
    ActivityConfiguration(for: SharingAttributes.self) { context in
      HStack {
        VStack(alignment: .leading) {
          Label(context.state.title, systemImage: context.state.symbol)
          Text(context.state.link).font(.caption).foregroundStyle(.secondary)
        }
        Spacer()
        actions(context.state).labelStyle(.iconOnly)
      }.padding()
    } dynamicIsland: { context in
      DynamicIsland {
        DynamicIslandExpandedRegion(.leading) {
          Label(context.state.title, systemImage: context.state.symbol)
            .font(.subheadline).lineLimit(1).minimumScaleFactor(0.75).padding(.leading, 5)
        }
        DynamicIslandExpandedRegion(.trailing) {
          Text(context.state.link)
            .font(.caption).lineLimit(1).minimumScaleFactor(0.75).padding(.trailing, 10)
        }
        DynamicIslandExpandedRegion(.bottom) {
          actions(context.state).labelStyle(.titleOnly)
        }
      } compactLeading: {
        Image(systemName: context.state.symbol)
      } compactTrailing: {
        Image(systemName: context.state.estop ? "stop.circle" :
                context.state.connected ? "antenna.radiowaves.left.and.right" : "antenna.radiowaves.left.and.right.slash")
          .accessibilityLabel(context.state.link)
      } minimal: {
        Image(systemName: context.state.symbol)
      }
    }
  }
}

@available(iOS 18.0, *)
private struct PauseControl: ControlWidget {
  var body: some ControlWidgetConfiguration {
    StaticControlConfiguration(kind: "HhSharing.Pause") {
      ControlWidgetButton(action: PauseSharing()) { Label("Pause sharing", systemImage: "pause.fill") }
    }.displayName("Pause sharing")
  }
}

@available(iOS 18.0, *)
private struct ResumeControl: ControlWidget {
  var body: some ControlWidgetConfiguration {
    StaticControlConfiguration(kind: "HhSharing.Resume") {
      ControlWidgetButton(action: ResumeSharing()) { Label("Resume sharing", systemImage: "play.fill") }
    }.displayName("Resume sharing")
  }
}

@available(iOS 18.0, *)
private struct StopControl: ControlWidget {
  var body: some ControlWidgetConfiguration {
    StaticControlConfiguration(kind: "HhSharing.Stop") {
      ControlWidgetButton(action: StopSharing()) { Label("Stop sharing", systemImage: "stop.fill") }
    }.displayName("Stop sharing")
  }
}
