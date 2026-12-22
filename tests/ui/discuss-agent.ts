// The scripted agent of the Discuss tab: the prototype's questions (prototype/index.html)
// on fixtures/coffee, in the language the message asks for. It answers each message by what it
// says, as the real one does, so a test can take the discussion anywhere.
import type { DiscussAgent } from '../../src/discuss/controller.ts';
import type { Draft, Question } from '../../src/discuss/log.ts';
import type { Handlers } from '../../src/discuss/session.ts';
import { fakeSession, type Step } from '../fake-session.ts';

type Two = [zh: string, en: string];
interface Q {
  id: string;
  target: string;
  title: Two;
  q: Two;
  why: Two;
  /** key, label, consequence, targets, then the comment it becomes; or, when the design already says so, the reason. */
  opts: [key: string, label: Two, consequence: Two, targets: string[], comment: Two | null, same?: Two][];
  /** The answer when the person asks about it first. */
  ans: Two;
  dependsOn?: string;
  when?: (a: Map<string, Standing>) => boolean;
}
interface Standing {
  id: string;
  status: string;
  answer?: { pick?: string; own?: string };
  comment?: string;
  settled?: boolean;
}

const QS: Q[] = [
  {
    id: 'race',
    target: 'sequence:booking#m4',
    title: ['最後一個名額', 'The last seat'],
    q: ['兩個人同時搶最後一個名額，靠什麼保證不會超收？', 'Two people go for the last seat at once. What stops an overbooking?'],
    why: ['App 先查剩餘名額，再送出預約。設計沒寫怎麼擋住「查的時候還有、送出時沒了」。', 'The app checks the seats first, then sends the booking. The design does not say how to catch a seat that was there at the check and gone at the submit.'],
    opts: [
      ['tx', ['寫入時在同一個交易裡再查一次', 'Check again in the same transaction as the write'], ['不會超收，改動最少；少數人填完才知道滿了', 'No overbooking, smallest change; a few people find out only after filling in the form'], ['sequence:booking#m4', 'sequence:booking#m5'], ['建立預約時，在同一個交易裡鎖住並檢查名額再寫入，避免兩人同時搶到最後一位而超收', 'When creating a booking, lock and check the seats in the same transaction as the write, so two people cannot both take the last seat']],
      ['hold', ['選時段時先保留 10 分鐘', 'Hold the seat for 10 minutes when a time is picked'], ['填表時不怕被搶；要多存保留時間，還要處理逾時釋放', 'Nobody loses a seat while typing; needs a hold time and a release when it runs out'], ['sequence:booking#m1', 'erd:core#bookings'], ['選時段時先保留名額 10 分鐘，bookings 記錄 held_until，逾時自動釋放', 'Hold the seat for 10 minutes when a time is picked; keep held_until in bookings and release it when it runs out']],
      ['over', ['允許少量超收，店家人工處理', 'Allow a little overbooking; the shop sorts it out'], ['最簡單；客人可能到現場才發現沒位子', 'Simplest; a guest may arrive to find no seat'], ['prose:doc#p-sys'], ['允許少量超收，由店家人工聯絡處理，在系統行為裡寫明', 'Allow a little overbooking that the shop handles by contacting people, and say so under system behaviour']],
    ],
    ans: ['現在的順序是 App 先查名額，再送出預約。兩個人都在對方送出前查到「剩 1」，就會兩筆都成功。所以檢查要和寫入放在一起，或是更早就先佔位。', 'Today the app checks the seats and then books. If two people both see 1 left before either submits, both bookings go through. So the check has to happen together with the write, or the seat has to be held earlier.'],
  },
  {
    id: 'dup',
    target: 'erd:core#bookings',
    title: ['重複預約', 'Booking twice'],
    q: ['同一個 Email 再預約同一堂課，要擋嗎？', 'Should the same email be able to book the same class again?'],
    why: ['Idempotency-Key 只擋同一次送出的重試，擋不住隔天再填一次。', 'Idempotency-Key only catches retries of one submit, not someone filling in the form again the next day.'],
    opts: [
      ['uniq', ['擋，每堂課每個 Email 限一筆', 'No, one booking per email per class'], ['不會誤佔名額；幫朋友報名要用對方的 Email', 'No seats taken by mistake; booking for a friend needs their email'], ['erd:core#bookings.email', 'openapi:api#postBookings'], ['同一堂課同一個 Email 只能有一筆預約（class_id + email 唯一），重複時回 409', 'One booking per email per class (class_id + email unique); return 409 for a second one']],
      ['party', ['一個 Email 一筆，但可以填人數', 'One booking per email, with a number of people'], ['揪團方便；名額要改用人數加總', 'Easy for groups; seats are then counted by people'], ['erd:core#bookings'], ['一筆預約可以填人數（party_size），名額用人數加總計算', 'Let a booking carry a number of people (party_size) and count seats by the total']],
      ['multi', ['不擋', 'Yes, let them'], ['最自由；分不出是手滑還是幫朋友訂', 'Most freedom; a slip and a booking for a friend look the same'], [], null, ['現在的設計就沒有擋重複', 'The design does not block repeats today']],
    ],
    ans: ['bookings 現在沒有任何唯一限制，所以同一個人訂三次會佔三個名額。', 'bookings has no unique constraint today, so one person booking three times takes three seats.'],
  },
  {
    id: 'mail',
    target: 'flow:user-booking#done',
    title: ['預約確認', 'Confirmation'],
    q: ['關掉畫面之後，使用者要去哪裡找自己的預約？', 'Once the screen is closed, where does someone find their booking?'],
    why: ['設計收了 Email，但沒寫會不會寄信；現在確認只出現在畫面上。', 'The design collects an email but never says whether one is sent; today the confirmation is only on the screen.'],
    opts: [
      ['mail', ['寄一封確認信', 'Send a confirmation email'], ['最符合預期；要串寄信服務', 'What people expect; needs an email service'], ['flow:user-booking#done'], ['預約成功後在背景寄確認信給使用者', 'After a booking succeeds, send the user a confirmation email in the background']],
      ['look', ['在 App 裡查得到', 'Let them look it up in the app'], ['不用寄信；要多一支 API，還要防止別人用 Email 查到個資', 'No email needed; one more API, and nobody may look up others by email'], ['flow:user-booking#done'], ['新增 GET /bookings/{id}，讓使用者在 App 裡查自己的預約', 'Add GET /bookings/{id} so people can look up their own booking in the app']],
      ['screen', ['只顯示在畫面上就好', 'On the screen is enough'], ['範圍最小；關掉就找不到了', 'Smallest scope; gone once it is closed'], [], null, ['現在的設計就只顯示在畫面上', 'The design already shows it only on the screen']],
    ],
    ans: ['目標寫的是「不必再傳訊息來回確認」。關掉畫面就找不到預約資訊的話，使用者多半還是會傳訊息來問。', 'The goal says nobody should need to message back and forth. If the details are gone once the screen closes, people will still message to ask.'],
  },
  {
    id: 'wait',
    target: 'prose:doc#p-out',
    title: ['候補名單', 'Waiting list'],
    q: ['你剛才提到候補，但「範圍外」寫這一版不做候補。以哪個為準？', 'You just mentioned a waiting list, but the design puts it out of scope for this version. Which one holds?'],
    why: ['兩邊互相矛盾，照著做的人不知道該聽哪一句。', 'The two contradict each other, and whoever builds this cannot tell which to follow.'],
    opts: [
      ['out', ['維持不做，滿了就請他改選時段', 'Leave it out; when full, ask them to pick another time'], ['範圍不變', 'Scope stays the same'], [], null, ['「範圍外」已經寫明不做候補', 'The design already puts a waiting list out of scope']],
      ['in', ['這一版就做候補', 'Build the waiting list in this version'], ['要多一張表，還要決定遞補順序和通知方式', 'One more table, and you need to decide the order and how people are told'], ['prose:doc#p-out'], ['把候補名單納入這一版，並從「範圍外」移除', 'Bring the waiting list into this version and take it off the out-of-scope line']],
    ],
    ans: ['候補要成立，得先有人會釋出名額。', 'A waiting list only works if seats free up.'],
    dependsOn: 'race',
    when: a => /候補|wait/i.test(a.get('race')?.answer?.own ?? ''),
  },
  {
    id: 'fail',
    target: 'sequence:booking#m8',
    title: ['確認信寄失敗', 'Email fails'],
    q: ['確認信寄失敗的時候，預約還算成立嗎？', 'If the confirmation email fails, does the booking still stand?'],
    why: ['你剛決定要寄信，寄信服務總有掛掉的時候。', 'You just decided to send email, and email services do go down.'],
    opts: [
      ['retry', ['算，背景重試 3 次', 'Yes, retry 3 times in the background'], ['使用者不受影響；極少數人收不到信', 'Users are not affected; a very few get no email'], ['sequence:booking#m8'], ['確認信寄送失敗不影響預約，在背景重試 3 次', 'A failed confirmation email does not affect the booking; retry 3 times in the background']],
      ['roll', ['不算，整筆取消', 'No, cancel the whole booking'], ['保證人人有信；寄信服務一掛，就沒人能預約', 'Everyone gets an email; when the service is down, nobody can book'], ['sequence:booking#m7'], ['確認信寄不出去就取消這筆預約並回 503', 'If the confirmation email cannot be sent, cancel the booking and return 503']],
    ],
    ans: ['放在背景寄，使用者送出後就不用多等。', 'In the background, nobody waits for it after the submit.'],
    dependsOn: 'mail',
    when: a => a.get('mail')?.answer?.pick === 'mail',
  },
];
export const CLOSING: Two = ['會影響這份設計的事都談完了。', 'Everything that would change this design is settled.'];

let lang: 0 | 1 = 0;
const question = (x: Q): Question => ({
  id: x.id,
  title: x.title[lang],
  question: x.q[lang],
  why: x.why[lang],
  targets: [x.target],
  options: x.opts.map(([key, label, consequence, targets]) => ({ key, label: label[lang], consequence: consequence[lang], targets })),
  dependsOn: x.dependsOn ? [x.dependsOn] : [],
});
const byId = (id: string) => QS.find(x => x.id === id)!;
const must = (why: string | null) => {
  if (why !== null) throw new Error(`the script's hand-over was refused: ${why}`);
};

/** What the agent does with one message. */
export const talk: Step = (h: Handlers, text) => {
  if (/Write in (\w+)/.test(text)) lang = /Write in English/.test(text) ? 1 : 0;
  const asked = /asks about question (\w+)/.exec(text)?.[1];
  if (asked) {
    h.onText(byId(asked).ans[lang]);
    return must(h.onRound([question(byId(asked))]));
  }
  const again = /reopened question (\w+)/.exec(text)?.[1];
  if (again) return must(h.onRound([question(byId(again))]));
  const at = new Map([...text.matchAll(/^\{"id":.*\}$/gm)].map(m => JSON.parse(m[0]) as Standing).map(s => [s.id, s]));
  if (text.includes('Turn the decisions into comments now')) {
    const drafts: Draft[] = [];
    const same: { decision: string; reason: string }[] = [];
    for (const s of at.values()) {
      if (s.status !== 'decided' || s.comment || s.settled) continue;
      const x = byId(s.id);
      const o = x.opts.find(y => y[0] === s.answer?.pick);
      if (o && !o[4]) same.push({ decision: s.id, reason: o[5]![lang] });
      else drafts.push({ id: `d${drafts.length + 1}`, decisions: [s.id], targets: [x.target], text: o ? o[4]![lang] : `${x.title[lang]}${lang ? ': ' : '：'}${s.answer?.own}` });
    }
    return must(h.onDrafts(drafts, same));
  }
  const next = QS.filter(x => (!at.has(x.id) || at.get(x.id)!.status === 'open') && (!x.when || x.when(at))).slice(0, 3);
  // What follows from the answers is more than the agent may ask one by one: it goes in the list.
  const may = Number(/You may still ask (\d)/.exec(text)?.[1] ?? 0);
  if (next.length && next.filter(x => !at.has(x.id)).length > may) must(h.onPlan(next.map(question)));
  else if (next.length) must(h.onRound(next.map(question)));
  else h.onText(CLOSING[lang]);
};

const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
const always = (s: Step): Step[] => Array<Step>(60).fill(s);

/** A whole agent by name: `talk` unless the test needs something else. */
export function discussAgent(name = 'talk'): DiscussAgent {
  // `old`: an install from before the browser, which is offered again.
  let state: 'ready' | 'absent' | 'noCli' = name === 'absent' || name === 'old' || name === 'noCli' ? (name === 'old' ? 'absent' : name) : 'ready';
  const steps: Record<string, Step[]> = {
    /** The turn goes on writing for a while after its round is there. */
    slow: [
      async (h, text) => {
        talk(h, text);
        for (let i = 1; i <= 12; i++) (await wait(250), h.onText(`step ${i}`));
        return { ok: true, session: 'fake-1' };
      },
      ...always(talk),
    ],
    /** An answer that takes a while. */
    thinking: always(async (h, text) => {
      await wait(1200);
      talk(h, text);
      return { ok: true, session: 'fake-1' };
    }),
    text: [h => h.onText('**先說明**：這份設計 <img src=x onerror=alert(1)> 很小。'), ...always(talk)],
    login: [() => ({ ok: false, reason: 'login', detail: 'Not logged in' }), ...always(talk)],
    /** The first question asked back fails. */
    askfail: [talk, () => ({ ok: false, reason: 'agent', detail: 'It broke' }), ...always(talk)],
    hang: [() => 'hang', ...always(talk)],
    /** Claude Code's own tools: a step, then a call auto mode asks about; the round comes once it is answered. */
    tools: [
      async (h, text) => {
        h.onTool?.({ tool: 'WebFetch', kind: 'web', summary: 'https://docs.example/refunds' });
        await h.onAsk!({ tool: 'Bash', kind: 'gh', summary: 'gh pr view 812', detail: 'gh pr view 812 --comments', why: 'It reads a pull request.' }, new AbortController().signal);
        await wait(1500);
        talk(h, text);
        return { ok: true, session: 'fake-1' };
      },
      ...always(talk),
    ],
  };
  return {
    open: fakeSession(steps[name] ?? always(talk)).open,
    state: () => state,
    old: () => name === 'old' && state === 'absent',
    install: async onLine => {
      onLine('bun add v1.3');
      await wait(600);
      onLine('installed zod');
      state = 'ready';
    },
  };
}
