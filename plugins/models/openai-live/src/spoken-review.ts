import { randomUUID } from 'node:crypto';
import { z } from 'zod';

export const voiceInput = z.strictObject({
  speaking: z.boolean(),
  playing: z.boolean(),
  reviewId: z.uuid().optional(),
});

export const category = z.enum(['inspect', 'local_edit', 'create_task', 'manual']);
type Review = {
  id: string;
  text: string;
  deadline: number;
  readback: string;
  answer: string;
  delivered: boolean;
  heardPlayback: boolean;
  ready: boolean;
  lastSpeech: number;
  lastWord: number;
};
type Decision = 'reading' | 'ready' | 'confirm' | 'cancel' | 'manual';

function words(text: string) {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s，。！？、：；,.!?:;“”"'‘’]/gu, '');
}

// A model label may narrow eligibility but cannot bypass local checks. Unknown
// languages, multi-step operations and privileged actions use the click path.
const sensitive = [
  /删|移除|清空|清除|清理|清掉|去掉|移走|抹除|格式化|关机|重启|停用|销毁|抹掉|卸载|覆盖|重置|撤销|回滚|丢弃/u,
  /发布|发版|上线|部署|推送|推到|提交|推上去|上架|传到|传给|转给|发一|发条|寄给|广播|公开|合并|发给|发到|发送|发出|转发|通知|回复|邀请|联系|共享|分享|邮件|上传|下载|外部|联网|同步到/u,
  /授权|权限|密码|密钥|凭据|付款|支付|购买|转账|下单|安装|运行命令|脚本|终端|数据库|生产环境/u,
  /delete|remove|erase|purge|drop|wipe|clean|destroy|uninstall|replaceall|overwrite|reset|revert|discard|formatdisk/iu,
  /publish|deploy|release|push|commit|merge|send|postto|forward|notify|invite|share|email|upload|download|broadcast|makepublic|tweet|messageto|syncwith/iu,
  /permission|password|credential|secret|token|transfer|purchase|payment|install|shell|script|production|sudo|chmod|curl|https?|rm-rf|[;&|<>@`\n]/iu,
];
const readOnly =
  /只读|只分析|只检查|不改|不要改|不要修改|别改|别修改|readonly|donotchange|dontchange|withoutchanging/iu;
const ordinary: Record<Exclude<z.infer<typeof category>, 'manual'>, RegExp> = {
  inspect:
    /检查|分析|查看|看看|阅读|读一下|查询|调研|排查|审查|梳理|总结|对比|列出|check|inspect|analy[sz]e|review|read|summari[sz]e|compare|list/iu,
  local_edit:
    /改|修改|调整|优化|修复|完善|添加|增加|更新|编辑|实现|新增|重构|edit|update|adjust|change|fix|add|refactor|implement/iu,
  create_task: /任务|待办|计划|task|todo|plan/iu,
};

function eligible(kind: z.infer<typeof category>, text: string, request: string) {
  if (kind === 'manual' || !request.trim() || text.length > 160 || request.length > 500)
    return false;
  for (const value of [request, text]) {
    const compact = words(value);
    if (kind === 'local_edit' && readOnly.test(compact)) return false;
    if (
      !ordinary[kind].test(compact) ||
      sensitive.some((pattern) => pattern.test(value) || pattern.test(compact))
    )
      return false;
    if (/[;；\n]|然后|接着|并且|之后再|\band then\b/iu.test(value)) return false;
  }
  return true;
}
const affirmative =
  /^(?:(?:嗯|好|好的|可以|对|是的|那就|现在)?(?:开始吧|确认执行|确认开始|确认下发|开始执行吧?|执行吧|可以开始了?|按这个执行)|(?:yes|ok|okay)?(?:goahead|startnow|startthetask|confirmandstart|proceed|startit))$/u;
const cancel =
  /^(?:算了|算了吧|取消|取消吧|取消任务|不要执行|别执行|不执行|不要开始|先别做|先不要|停|cancel|cancelit|nevermind|donotstart|stop)$/u;

// A review belongs to one Live socket. Only a new microphone turn following a
// matching audible readback can be used. The function-call channel has no vote.
export class SpokenReview {
  private enabled = false;
  private request = '';
  private lastRole: 'user' | 'assistant' | undefined;
  private pending: Review | undefined;
  private invalidated = false;

  offer(text: string, kind: z.infer<typeof category>) {
    this.pending = undefined;
    this.invalidated = false;
    const request = this.request;
    this.request = '';
    if (!this.enabled || !eligible(kind, text, request)) return;
    const question = /[\u3400-\u9fff]/u.test(text) ? '现在开始吗？' : 'Shall I start now?';
    this.pending = {
      id: randomUUID(),
      text,
      deadline: Date.now() + 30000,
      readback: '',
      answer: '',
      delivered: false,
      heardPlayback: false,
      ready: false,
      lastSpeech: 0,
      lastWord: 0,
    };
    return { mode: 'spoken', readback: text + ' ' + question };
  }
  transcript(role: 'user' | 'assistant', delta: string) {
    if (!this.enabled) return;
    if (role === 'user')
      this.request = ((this.lastRole === 'user' ? this.request : '') + delta).slice(-501);
    this.lastRole = role;
    const p = this.pending;
    if (!p) return;
    if (role === 'assistant') {
      if (!p.ready) p.readback = (p.readback + delta).slice(-500);
      else if (!p.answer) this.invalidated = true;
      return;
    }
    if (!p.ready || !p.lastSpeech || Date.now() - p.lastSpeech > 3500) this.invalidated = true;
    p.lastWord = Date.now();
    p.answer += delta;
    if (p.answer.length > 80) this.invalidated = true;
  }
  sample(input: z.infer<typeof voiceInput> | undefined) {
    this.enabled = !!input;
    if (!input) this.request = '';
    const p = this.pending;
    if (!p) return;
    const now = Date.now();
    const result = (state: Decision) => {
      if (state !== 'reading' && state !== 'ready') this.pending = undefined;
      return { id: p.id, state };
    };
    if (!input || now >= p.deadline || this.invalidated || (p.delivered && p.id !== input.reviewId))
      return result('manual');
    p.delivered = true;
    if (!p.ready) {
      if (input.playing && input.reviewId === p.id) p.heardPlayback = true;
      const spoken = words(p.readback);
      const task = words(p.text);
      const match = [
        '现在开始吗',
        '现在执行吗',
        '可以开始吗',
        'shallistartnow',
        'shouldistartnow',
      ].some((q) =>
        ['', '好的', '我来', '我会', '我将', '确认一下', 'ok', 'okay', 'iwill'].some(
          (prefix) => spoken === prefix + task + q,
        ),
      );
      if (!match || !p.heardPlayback || input.playing || input.speaking || input.reviewId !== p.id)
        return result('reading');
      p.ready = true;
      p.deadline = now + 12000;
    }
    if (input.speaking && input.playing) return result('manual');
    if (input.speaking) p.lastSpeech = now;
    if (!p.answer || input.speaking || now - Math.max(p.lastSpeech, p.lastWord) < 1200)
      return result('ready');
    const answer = words(p.answer);
    if (cancel.test(answer)) return result('cancel');
    if (/[?？]/u.test(p.answer) || (answer !== '确认' && !affirmative.test(answer)))
      return result('manual');
    return result('confirm');
  }
}
