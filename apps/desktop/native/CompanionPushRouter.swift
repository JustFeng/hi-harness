import Foundation

// The host supplies a current, account-scoped list of opted-in installations.
// Device IDs are grants. Direct and Hub grants may refer to the same installation.
@MainActor
struct CompanionPushRouter {
    enum Platform { case ios, android }
    enum Kind: String, CaseIterable { case approval, failed, unknown, result }
    enum Content { case generic, category }

    struct Route {
        let deviceID: String
        let installationID: String
        let platform: Platform
        var kinds = Set(Kind.allCases)
        var minimumIntervalSeconds: UInt = 30
        var content: Content = .generic
    }

    // Only the Runtime can resolve a device grant to a provider token. It must
    // check current ownership, opt-in, revocation and rate limits before sending.
    struct Delivery {
        let scope: String
        let deviceID: String
        let platform: Platform
        let itemKeys: [String]
        let title: String
        let body: String
    }

    private let routes: (String) -> [Route]
    private let enqueue: ([Delivery]) -> Void
    private let now: () -> TimeInterval
    private var lastAttempt: [String: TimeInterval] = [:]
    private var activeScope: String?

    // Both callbacks are synchronous. A future transport owns its queue and
    // must not block presentation while waiting for a network response.
    init(routes: @escaping (String) -> [Route],
         now: @escaping () -> TimeInterval = { ProcessInfo.processInfo.systemUptime },
         enqueue: @escaping ([Delivery]) -> Void) {
        self.routes = routes
        self.now = now
        self.enqueue = enqueue
    }

    mutating func reset() {
        lastAttempt.removeAll()
        activeScope = nil
    }

    mutating func route(_ items: [CompanionItem], scope: String) {
        guard !scope.isEmpty else { return }
        if activeScope != scope { reset(); activeScope = scope }

        // Output requests require an explicit channel claim. A desktop claim
        // must never be reused to deliver a mobile notification.
        var keys = Set<String>()
        let eligible = items.filter {
            $0.systemNotification && $0.seen != true && $0.outputRequestId == nil &&
            $0.outputChannels == nil && Kind(rawValue: $0.kind) != nil && keys.insert($0.key).inserted
        }
        guard !eligible.isEmpty else { return }
        let subscriptions = routes(scope)
        let active = Set(subscriptions.map(\.installationID))
        lastAttempt = lastAttempt.filter { active.contains($0.key) }
        let time = now()
        var selected = Set<String>()
        var deliveries: [Delivery] = []
        for route in subscriptions {
            let id = route.installationID
            guard !id.isEmpty, !route.deviceID.isEmpty, !route.kinds.isEmpty else { continue }
            let matches = eligible.filter { item in
                guard let kind = Kind(rawValue: item.kind) else { return false }
                return route.kinds.contains(kind)
            }
            guard !matches.isEmpty, selected.insert(id).inserted else { continue }
            if let last = lastAttempt[id], time - last < TimeInterval(route.minimumIntervalSeconds) { continue }
            let text: (String, String)
            switch route.content {
            case .generic:
                text = ("hi harness", DesktopLanguage.text("你有一条新提醒，打开 App 查看。", "You have a new notification. Open the app for details."))
            case .category:
                text = Self.noticeText(matches, previews: false)
            }
            lastAttempt[id] = time
            deliveries.append(Delivery(scope: scope, deviceID: route.deviceID, platform: route.platform,
                                       itemKeys: matches.map(\.key), title: text.0, body: text.1))
        }
        if !deliveries.isEmpty { enqueue(deliveries) }
    }

    static func noticeText(_ candidates: [CompanionItem], previews: Bool) -> (String, String) {
        let item = candidates[0]
        if candidates.count > 1 {
            return (item.requiresAction ? DesktopLanguage.text("有 \(candidates.count) 件事需要你处理", "\(candidates.count) items need your attention") : DesktopLanguage.text("有 \(candidates.count) 项回复已准备好", "\(candidates.count) replies are ready"), DesktopLanguage.text("打开 hi harness 查看全部事项。", "Open hi harness to view all tasks."))
        }
        if previews { return (item.displayTitle, String(item.displaySummary.prefix(160))) }
        let titles = ["approval": DesktopLanguage.text("有一项请求等待你确认", "A request needs your confirmation"), "unknown": DesktopLanguage.text("有一项执行结果需要核对", "A run result needs review"), "failed": DesktopLanguage.text("有一项请求未能完成", "A request did not complete"), "result": DesktopLanguage.text("你等待的回复已准备好", "The reply you’re waiting for is ready")]
        return (titles[item.kind] ?? "hi harness", DesktopLanguage.text("打开 hi harness 查看详情。", "Open hi harness for details."))
    }
}
