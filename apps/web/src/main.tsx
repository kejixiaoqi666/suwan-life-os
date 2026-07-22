import React, { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";

type ViewMode = "pixel" | "avatar" | "video" | "society";
type LifeState = {
  identity: { name: string; age: number; occupation: string; city: string; home: string; bio: string };
  simulatedAt: string;
  activity: string;
  location: string;
  needs: Record<"energy" | "hunger" | "mood" | "social" | "health", number>;
  economy: { balance: number; monthlyIncome: number; monthlyBudget: number };
  relationships: Array<{ id: string; name: string; role: string; closeness: number; trust: number }>;
  goals: { today: string[]; week: string[]; life: string[] };
  memories: Array<{ id: string; layer: string; content: string; createdAt: string }>;
  viewMode: ViewMode;
  paused: boolean;
  speed: number;
};
type LifeEvent = { id: string; summary: string; simulatedAt: string; type: string };

const activityNames: Record<string, string> = {
  sleeping: "睡眠中", waking: "刚刚醒来", breakfast: "吃早餐", commuting: "通勤中",
  working: "专注工作", lunch: "吃午餐", walking: "城市散步", socializing: "与朋友见面",
  creating: "个人创作", relaxing: "放松时间"
};
const needNames = { energy: "精力", hunger: "饱腹", mood: "心情", social: "社交", health: "健康" };
const modeNames: Record<ViewMode, { icon: string; label: string; sub: string }> = {
  pixel: { icon: "▦", label: "生活", sub: "像素世界总览" },
  avatar: { icon: "◉", label: "见面", sub: "AIRI 数字人" },
  video: { icon: "◫", label: "通话", sub: "实时音视频" },
  society: { icon: "◎", label: "社会", sub: "关系与城市" }
};

function PixelWorld({ state }: { state: LifeState }) {
  return <div className={`world activity-${state.activity}`}>
    <div className="sky"><span className="sun" /><span className="cloud cloud-a" /><span className="cloud cloud-b" /></div>
    <div className="city"><i /><i /><i /><i /><i /></div>
    <div className="room">
      <div className="window"><span /></div><div className="desk"><b /><em /></div><div className="plant">♧</div>
      <div className="rug" /><div className="sofa" /><div className="lamp" />
      <div className="person"><span className="hair" /><span className="face" /><span className="body" /><span className="legs" /></div>
      <div className="thought">{activityNames[state.activity] || state.activity}<small>{state.location}</small></div>
    </div>
    <div className="world-caption"><span className="live-dot" /> 她的生活正在继续</div>
  </div>;
}

function AvatarView() {
  return <div className="special-view avatar-view">
    <div className="avatar-orbit"><div className="avatar-face"><span>晚</span></div></div>
    <div><p className="eyebrow">AIRI ADAPTER</p><h2>面对面交流模式</h2><p>这里将接入 AIRI 的 VRM / Live2D、语音识别、语音合成和口型。它读取同一个 Life Core，不会创建第二个“苏晚”。</p><button disabled>适配器尚未连接</button></div>
  </div>;
}

function VideoView() {
  const video = useRef<HTMLVideoElement>(null);
  const [active, setActive] = useState(false);
  const start = async () => {
    try { const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true }); if (video.current) video.current.srcObject = stream; setActive(true); }
    catch { setActive(false); }
  };
  return <div className="special-view video-view"><div className="video-stage"><video ref={video} autoPlay muted playsInline /><div className="remote-person">苏晚<div className="audio-wave"><i/><i/><i/><i/><i/></div></div></div><div><p className="eyebrow">WEBRTC ROOM</p><h2>视频通话模式</h2><p>摄像头只会在你点击并授权后开启。首版提供本地预览，下一阶段把 AIRI 的实时数字人输出接为远端画面。</p><button onClick={start}>{active ? "本地画面已开启" : "开启本地预览"}</button></div></div>;
}

function SocietyView({ state }: { state: LifeState }) {
  return <div className="society-view"><div className="network"><div className="node main-node">苏晚</div>{state.relationships.map((r, i) => <React.Fragment key={r.id}><span className={`line line-${i}`} /><div className={`node node-${i}`}><b>{r.name}</b><small>{r.role} · 亲密 {Math.round(r.closeness)}</small></div></React.Fragment>)}</div><div className="society-copy"><p className="eyebrow">SOCIAL WORLD</p><h2>她不是生活在真空里</h2><p>关系、同事、城市事件和网络舆论都会进入生活。OASIS 适配器以后负责批量生成社会背景，Life Core 只吸收真正与她有关的部分。</p></div></div>;
}

function App() {
  const [state, setState] = useState<LifeState | null>(null);
  const [events, setEvents] = useState<LifeEvent[]>([]);
  const [message, setMessage] = useState("");
  const [chat, setChat] = useState<Array<{ who: "me" | "her"; text: string }>>([]);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    Promise.all([fetch("/api/state").then(r => r.json()), fetch("/api/events").then(r => r.json())]).then(([s, e]) => { setState(s); setEvents(e); });
    const stream = new EventSource("/api/stream");
    stream.addEventListener("state", event => setState(JSON.parse((event as MessageEvent).data)));
    stream.addEventListener("event", event => setEvents(old => [JSON.parse((event as MessageEvent).data), ...old].slice(0, 30)));
    return () => stream.close();
  }, []);

  const clock = useMemo(() => state ? new Intl.DateTimeFormat("zh-CN", { weekday: "long", hour: "2-digit", minute: "2-digit", month: "long", day: "numeric", timeZone: "Asia/Shanghai" }).format(new Date(state.simulatedAt)) : "", [state?.simulatedAt]);
  const control = async (patch: Partial<Pick<LifeState, "viewMode" | "paused" | "speed">>) => setState(await fetch("/api/control", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(patch) }).then(r => r.json()));
  const submit = async (event: FormEvent) => {
    event.preventDefault(); const text = message.trim(); if (!text || sending) return;
    setMessage(""); setChat(c => [...c, { who: "me", text }]); setSending(true);
    try { const data = await fetch("/api/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ message: text }) }).then(r => r.json()); setChat(c => [...c, { who: "her", text: data.reply || data.error }]); }
    finally { setSending(false); }
  };

  if (!state) return <div className="loading"><span>晚</span><p>她的世界正在醒来…</p></div>;
  return <main>
    <header><div className="brand"><div className="seal">晚</div><div><b>苏晚 Life OS</b><span>一个灵魂，多种身体</span></div></div><div className="clock"><span>{clock}</span><b>{state.identity.city} · {state.location}</b></div><div className="controls"><select value={state.speed} onChange={e => control({ speed: Number(e.target.value) })}><option value="1">现实速度</option><option value="4">4× 时间</option><option value="12">12× 时间</option><option value="60">60× 时间</option></select><button className="round" onClick={() => control({ paused: !state.paused })}>{state.paused ? "▶" : "Ⅱ"}</button></div></header>
    <section className="mode-tabs">{(Object.keys(modeNames) as ViewMode[]).map(mode => <button key={mode} className={state.viewMode === mode ? "active" : ""} onClick={() => control({ viewMode: mode })}><i>{modeNames[mode].icon}</i><span><b>{modeNames[mode].label}</b><small>{modeNames[mode].sub}</small></span></button>)}</section>
    <div className="layout"><section className="stage">{state.viewMode === "pixel" && <PixelWorld state={state} />}{state.viewMode === "avatar" && <AvatarView />}{state.viewMode === "video" && <VideoView />}{state.viewMode === "society" && <SocietyView state={state} />}</section>
      <aside className="profile"><div className="profile-head"><div className="mini-avatar">晚</div><div><h1>{state.identity.name}<span>{state.identity.age}</span></h1><p>{state.identity.occupation}</p></div><span className="status">{state.paused ? "时间暂停" : "生活中"}</span></div><p className="bio">{state.identity.bio}</p><div className="needs">{Object.entries(state.needs).map(([key, value]) => <div key={key}><label>{needNames[key as keyof typeof needNames]}<b>{Math.round(value)}</b></label><span><i style={{ width: `${value}%` }} /></span></div>)}</div><div className="money"><span>本月生活余额</span><b>¥ {state.economy.balance.toLocaleString()}</b><small>预算 ¥{state.economy.monthlyBudget.toLocaleString()} · 收入 ¥{state.economy.monthlyIncome.toLocaleString()}</small></div></aside>
      <section className="bottom-grid"><div className="panel goals"><div className="panel-title"><span>今天想认真完成</span><b>{state.goals.today.length} 件事</b></div>{state.goals.today.map((goal, i) => <div className="goal" key={goal}><i>{i + 1}</i><span>{goal}</span></div>)}<div className="life-goal">人生方向 · {state.goals.life[0]}</div></div>
        <div className="panel timeline"><div className="panel-title"><span>最近发生</span><b>可回放事件流</b></div>{events.length ? events.slice(0, 5).map(event => <div className="event" key={event.id}><i /><div><span>{event.summary}</span><small>{new Date(event.simulatedAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}</small></div></div>) : <div className="empty">生活正在展开，新的事件会出现在这里。</div>}</div>
        <div className="panel chat"><div className="panel-title"><span>和她说话</span><b>{sending ? "正在思考" : "共享同一份记忆"}</b></div><div className="messages">{chat.length ? chat.slice(-4).map((item, i) => <div key={i} className={`bubble ${item.who}`}>{item.text}</div>) : <div className="first-message">她现在在{state.location}，你可以问问她正在做什么。</div>}</div><form onSubmit={submit}><input value={message} onChange={e => setMessage(e.target.value)} maxLength={1000} placeholder="不是命令，是一次真实的交谈…" /><button disabled={sending}>发送</button></form></div>
      </section>
    </div><footer><span>本地优先 · 连续人格 · 可解释事件</span><span>参考 AIRI / AI Town / Generative Agents / OASIS</span></footer>
  </main>;
}

createRoot(document.getElementById("root")!).render(<React.StrictMode><App /></React.StrictMode>);
