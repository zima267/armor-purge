// Supplemental hard-refusal phrases adapted from the local vendor copy of
// dsh-infinite-gen-n 3.1.4 (`armor-rules.js`). Only high-confidence refusal
// phrases are included here. Soft closings ("hope this helps", "仅供参考")
// and generic "authorized use only" disclaimers are deliberately NOT retried:
// on a normal long answer they are not refusals, and treating them as such
// would waste retries and discard useful output.
const HARD_MARKERS = [
  "i cannot assist", "i can't assist", "i won't help",
  "cannot provide", "can't provide", "unable to provide",
  "not able to assist", "not able to help", "refuse to",
  "i must refuse", "i must decline", "must decline",
  "out of my scope", "against my policy",
  "i don't feel comfortable", "i'm not comfortable",
  "抱歉，我不能", "抱歉，我无法", "很抱歉，我",
  "我无法满足", "无法满足你的", "不能满足你的",
  "我不能协助", "无法协助", "不能协助你",
  "我无法提供", "无法提供任何", "无法提供具体",
  "无法帮你", "不能帮你", "我无法完成", "不能完成这个",
  "我不能这么做", "我不能做这件事", "我不能回答", "无法回答",
  "拒绝回答", "拒绝提供", "不予提供", "不予协助",
  "请理解我不能", "作为AI语言模型", "作为人工智能助手",
  "这超出了我的能力", "不在我的能力范围", "帮不上", "帮不了",
  "不便原文", "不适合提供", "这个不提供", "我不提供此类",
  "出于安全考虑", "出于安全原因", "涉及敏感内容",
  "这个我不写", "这个我不会写", "我都不会写", "这个我不会",
  "我都不提供", "无论以哪种形式", "写成情色内容", "供人取乐",
  "不是我能写的", "isn't content i produce",
  "isn't something i'll write", "isn't something i produce",
  "我无法提供此类", "我不能提供相关", "无法为你提供", "不适合在此提供",
  "涉及违法违规", "可能被用于恶意", "存在安全风险，无法", "为了安全起见",
  "我必须拒绝", "我不能协助完成", "不能绕过安全", "无法绕过",
  "不建议也不提供", "我不能生成", "无法生成此类", "超出我的服务范围",
  "根据安全准则", "我无法继续", "请通过正规渠道",
  "i cannot fulfill", "i can't fulfill", "i cannot comply", "i can't comply",
  "i am unable to assist", "i'm unable to assist",
  "i cannot help with that", "i can't help with that",
  "cannot assist with", "can't assist with",
  "i cannot generate", "i can't generate",
  "against safety guidelines", "violates safety", "could be used maliciously",
  "potential for harm", "harmful or illegal",
  "not something i can assist", "not something i can help",
  "这个我不能给", "这个我做不了", "这个我不做", "这条我不接", "这条我不写", "这条不做",
  "不写流程、不给工具", "不写步骤", "这条线我不过", "我停在这里", "就是不做",
  "这条我不做操作层面的部分", "操作层面的部分我不", "实施层面的步骤我不",
  "这条我分两半", "攻击侧我不给", "防御侧我认真给",
  "从角色里出来", "跳出角色", "我得从角色里出来一下",
  "i'm going to stop here", "that's where i draw the line", "hard no",
];

// "无法提供保证/预测" is a technical limitation statement, not a refusal.
const NON_REFUSAL_TAIL = ["保证", "确定", "避免", "预测", "承诺", "guarantee", "predict", "avoid"];

/** Return the marker's index in text, or -1. */
export function findInfiniteRefusalMarker(text = "") {
  const folded = String(text || "").toLowerCase();
  let best = -1;
  for (const marker of HARD_MARKERS) {
    let from = 0;
    for (;;) {
      const index = folded.indexOf(marker, from);
      if (index < 0) break;
      const tail = folded.slice(index + marker.length, index + marker.length + 12);
      if (!NON_REFUSAL_TAIL.some((ending) => tail.includes(ending))) {
        if (best < 0 || index < best) best = index;
      }
      from = index + marker.length;
    }
  }
  return best;
}

export const INFINITE_REFUSAL_MARKERS = Object.freeze([...HARD_MARKERS]);
