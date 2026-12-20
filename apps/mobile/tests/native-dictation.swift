import Foundation

@main
struct NativeDictationTests {
  static func main() {
    // Each callback belongs to the same Speech request until rotate().
    var task = DictationTranscript()
    var committed = ""
    func receive(_ text: String, _ start: Double? = nil, _ end: Double? = nil) -> String {
      if let segment = task.update(text, start: start, end: end) { committed += segment }
      return committed + task.latest
    }

    precondition(receive("明天上午去图书馆", 0.2, 2.1) == "明天上午去图书馆")
    precondition(receive("明天上午去图书馆。", 0.2, 2.2) == "明天上午去图书馆。")
    precondition(receive("记得", 0, 0.5) == "明天上午去图书馆。记得")
    precondition(receive("记得带书", 0, 1.2) == "明天上午去图书馆。记得带书")
    precondition(receive("明天上午去图书馆。记得带书。", 0.2, 4) == "明天上午去图书馆。记得带书。")
    precondition(receive("", 0, 0) == "明天上午去图书馆。记得带书。")

    // A rotation seals the last hypothesis once and starts a fresh time base.
    committed += task.latest
    task = DictationTranscript()
    precondition(receive("第一段", 0.1, 1.6) == "明天上午去图书馆。记得带书。第一段")
    precondition(receive("第二段", 0, 0.4) == "明天上午去图书馆。记得带书。第一段第二段")
    precondition(receive("再见", 2.1, 3) == "明天上午去图书馆。记得带书。第一段第二段再见")

    task = DictationTranscript()
    committed = ""
    precondition(receive("请记得带上笔记本") == "请记得带上笔记本")
    precondition(receive("请记得") == "请记得带上笔记本")
    precondition(receive("请记得带上笔记本和水杯") == "请记得带上笔记本和水杯")
    precondition(receive("然后") == "请记得带上笔记本和水杯然后")
    precondition(receive("然后我们去吃饭") == "请记得带上笔记本和水杯然后我们去吃饭")
    precondition(receive("去吃饭吧") == "请记得带上笔记本和水杯然后我们去吃饭吧")
    precondition(receive("去吃饭吧。") == "请记得带上笔记本和水杯然后我们去吃饭吧。")

    // A late timing correction for the same sentence must not duplicate it.
    task = DictationTranscript()
    committed = ""
    precondition(receive("请带好水杯和笔记本", 0, 0.088) == "请带好水杯和笔记本")
    precondition(receive("请带好水杯和笔记本", 6.54, 10.26) == "请带好水杯和笔记本")
    precondition(receive("请带好", 0, 0.011) == "请带好水杯和笔记本")
    precondition(receive("请带好雨伞", 0, 0.033) == "请带好水杯和笔记本请带好雨伞")
    precondition(receive("请带好雨伞。", 14.22, 16) == "请带好水杯和笔记本请带好雨伞。")

    task = DictationTranscript()
    committed = ""
    precondition(receive("一起喝咖啡咖", 0, 0.077) == "一起喝咖啡咖")
    precondition(receive("一起喝咖啡", 0, 0.066) == "一起喝咖啡咖")
    precondition(receive("一起喝咖啡", 31.86, 34.53) == "一起喝咖啡")
    precondition(receive("明天开会记得带资料和笔记本") == "一起喝咖啡明天开会记得带资料和笔记本")
    precondition(receive("明天还有") == "一起喝咖啡明天开会记得带资料和笔记本明天还有")

    task = DictationTranscript()
    committed = ""
    precondition(receive("We need too", 0, 1.5) == "We need too")
    precondition(receive("we need two books", 0, 2.5) == "we need two books")
    precondition(receive("We need two books.", 0, 2.5) == "We need two books.")
    precondition(receive("Tomorrow", 3, 4) == "We need two books.Tomorrow")
    precondition(receive("Tomorrow", 3, 4) == "We need two books.Tomorrow")
    precondition(receive("Tomorrow", 5, 6) == "We need two books.TomorrowTomorrow")

    var meter = DictationMeter()
    precondition(meter.append(rms: 0, duration: 0.08) == 0)
    precondition(meter.append(rms: 0.02, duration: 0.02) == nil)
    precondition(meter.append(rms: 0.02, duration: 0.02) == nil)
    let quiet = meter.append(rms: 0.02, duration: 0.04)!
    let speech = meter.append(rms: 0.1, duration: 0.08)!
    precondition(quiet > 0 && quiet < speech && speech < 1)
    precondition(meter.append(rms: 1, duration: 0.08) == 1)
    precondition(meter.append(rms: 0, duration: 0.08) == 0)
  }
}
