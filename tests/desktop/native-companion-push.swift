import Foundation

@main struct CompanionPushTest {
    @MainActor static func main() {
        typealias Router = CompanionPushRouter
        var time: TimeInterval = 100
        var routes: [Router.Route] = [
            .init(deviceID: "direct", installationID: "phone", platform: .ios,
                  kinds: [.approval, .failed], minimumIntervalSeconds: 30, content: .category),
            .init(deviceID: "hub", installationID: "phone", platform: .ios, kinds: [.approval]),
            .init(deviceID: "tablet", installationID: "tablet", platform: .android,
                  kinds: [.approval, .result], minimumIntervalSeconds: 10),
        ]
        var batches: [[Router.Delivery]] = []
        var router = Router(routes: { scope in scope == "disabled" ? [] : routes },
                            now: { time }, enqueue: { batches.append($0) })

        func item(_ key: String, kind: String = "approval", visible: Bool = true,
                  seen: Bool = false, claim: Bool = false) -> CompanionItem {
            CompanionItem(key: key, kind: kind, conversationId: "conversation", goalId: nil,
                          runId: nil, approvalId: nil, title: "private title", summary: "private message",
                          createdAt: "", requiresAction: kind != "result", systemNotification: visible,
                          seen: seen, outputRequestId: claim ? "claimed" : nil)
        }

        let approval = item("a")
        let result = item("r", kind: "result")
        var restricted = item("restricted")
        restricted.outputChannels = ["desktop_notification"]
        router.route([approval], scope: "")
        router.route([approval], scope: "disabled")
        router.route([restricted, item("silent", visible: false), item("seen", seen: true),
                      item("claim", claim: true), item("unsupported", kind: "future")], scope: "one")
        precondition(batches.isEmpty)

        // Separate grants on one installation do not produce duplicate banners.
        router.route([approval, approval, result], scope: "one")
        precondition(batches.count == 1 && batches[0].count == 2)
        let phone = batches[0][0], tablet = batches[0][1]
        precondition(phone.deviceID == "direct" && phone.platform == .ios && phone.itemKeys == ["a"])
        precondition(tablet.deviceID == "tablet" && tablet.platform == .android && tablet.itemKeys == ["a", "r"])
        precondition(phone.title != "hi harness" && tablet.title == "hi harness")
        for delivery in batches[0] {
            precondition(delivery.scope == "one")
            precondition(!delivery.title.contains("private") && !delivery.body.contains("private"))
        }
        let preview = Router.noticeText([approval], previews: true)
        precondition(preview.0 == "private title" && preview.1 == "private message")

        time += 9
        router.route([item("too-soon")], scope: "one")
        precondition(batches.count == 1)
        time += 1
        router.route([item("tablet-only")], scope: "one")
        precondition(batches.count == 2 && batches[1].map(\.deviceID) == ["tablet"])
        routes.removeFirst()
        time += 19
        router.route([item("switch")], scope: "one")
        precondition(batches[2].map(\.deviceID) == ["tablet"])
        time += 1
        router.route([item("boundary")], scope: "one")
        precondition(batches[3].map(\.deviceID) == ["hub"])

        // No stale device list after revocation, no shared cooldown across account scopes.
        routes.removeFirst()
        router.route([item("new-account")], scope: "two")
        precondition(batches[4].map(\.deviceID) == ["tablet"] && batches[4][0].scope == "two")
        routes.removeAll()
        time += 60
        router.route([item("removed")], scope: "two")
        precondition(batches.count == 5)
        print("Companion push routing passed")
    }
}
