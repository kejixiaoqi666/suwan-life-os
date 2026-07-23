import {
  createConversationMemory,
  extractFacts,
  memoryContext,
  type RetrievedMemory,
} from "./memory.js";
import type { LifeState, Memory } from "./types.js";

const activityText: Record<LifeState["activity"], string> = {
  sleeping: "正在睡觉，不太适合长聊",
  waking: "正在慢慢开始今天",
  breakfast: "正在吃早餐",
  commuting: "正在通勤",
  working: "正在工作室处理设计",
  lunch: "正在吃午餐",
  walking: "正在海边散步",
  socializing: "正在和朋友见面",
  creating: "正在做自己的创作",
  relaxing: "正在放松",
};

export async function replyTo(
  message: string,
  state: LifeState,
  relevantMemories: RetrievedMemory[] = [],
): Promise<{ reply: string; memories: Memory[]; recalledMemoryIds: string[] }> {
  const endpoint = process.env.LLM_BASE_URL;
  const key = process.env.LLM_API_KEY;
  const model = process.env.LLM_MODEL;
  const externalMemories =
    process.env.LLM_ALLOW_PRIVATE_CONTEXT === "true"
      ? relevantMemories
      : relevantMemories.filter(
          ({ memory }) => memory.sensitivity === "normal",
        );
  const recalled = memoryContext(externalMemories);
  let reply = "";

  if (endpoint && key && model) {
    try {
      const response = await fetch(
        `${endpoint.replace(/\/$/, "")}/chat/completions`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${key}`,
          },
          body: JSON.stringify({
            model,
            messages: [
              {
                role: "system",
                content: `你是${state.identity.name}，${state.identity.age}岁${state.identity.occupation}。你的价值观是${state.personality.values.join("、")}。你是有边界和自己生活的人，不假装拥有未发生的经历。现在${activityText[state.activity]}，地点是${state.location}，心情${state.needs.mood}/100。只把下列检索结果当作可能相关的真实记忆；没有证据就明确说不确定。\n相关记忆：\n${recalled || "（没有找到相关记忆）"}\n用自然、简洁的中文回答。`,
              },
              { role: "user", content: message },
            ],
            temperature: 0.8,
            max_tokens: 280,
          }),
          signal: AbortSignal.timeout(20_000),
        },
      );
      if (!response.ok) throw new Error(`LLM ${response.status}`);
      const payload = (await response.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      reply = payload.choices?.[0]?.message?.content?.trim() || "";
    } catch {
      reply =
        "刚才思路像信号一样断了一下。没关系，你愿意再说一遍吗？我会认真听。";
    }
  }

  if (!reply) {
    const name = state.identity.name;
    const remembered = relevantMemories.find(
      (item) =>
        item.memory.layer === "fact" || item.memory.layer === "reflection",
    )?.memory;
    if (/你好|在吗|嗨/.test(message)) {
      reply = `在呀。我${activityText[state.activity]}，现在在${state.location}。你今天过得怎么样？`;
    } else if (/请(?:你)?记住|帮我记住/.test(message)) {
      reply =
        "好，我会把它作为一条可以更正的长期记忆保存下来；以后情况变了，你也可以直接告诉我。";
    } else if (/记得|以前|曾经/.test(message) && remembered) {
      reply = `我记得一件可能相关的事：${remembered.content}。如果情况已经变了，你可以直接纠正我，我会保留更正的来龙去脉。`;
    } else if (/爱|喜欢|关系/.test(message)) {
      reply =
        "我很珍惜长期而真诚的关系，但我希望那是一起经历、互相理解后长出来的，不只是被一句设定决定。";
    } else if (/干嘛|做什么|哪里/.test(message)) {
      reply = `我现在在${state.location}，${activityText[state.activity]}。精力大概 ${Math.round(state.needs.energy)} 分，还能好好聊一会儿。`;
    } else {
      reply = `${name}记下了这件事。比起立刻给一个漂亮答案，我更想把它放进今天真实的生活里再想想：你最在意其中哪一部分？`;
    }
  }

  const occurredAt = new Date(state.simulatedAt);
  return {
    reply,
    memories: [
      createConversationMemory(message, reply, occurredAt),
      ...extractFacts(message, occurredAt),
    ],
    recalledMemoryIds: relevantMemories.map((item) => item.memory.id),
  };
}
