import React, { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";

type ViewMode = "pixel" | "avatar" | "video" | "society";
type LifeState = {
  identity: {
    name: string;
    age: number;
    occupation: string;
    city: string;
    home: string;
    bio: string;
  };
  simulatedAt: string;
  activity: string;
  location: string;
  needs: Record<"energy" | "hunger" | "mood" | "social" | "health", number>;
  economy: { balance: number; monthlyIncome: number; monthlyBudget: number };
  relationships: Array<{
    id: string;
    name: string;
    role: string;
    closeness: number;
    trust: number;
  }>;
  goals: { today: string[]; week: string[]; life: string[] };
  lifeMeta: {
    currentDateKey: string;
    lastReflectionDate?: string;
    totalDaysLived: number;
    totalMemories: number;
    revision: number;
  };
  memorySummary: {
    total: number;
    activeWorkingSet: number;
    lastReflectionDate: string | null;
  };
  approvalSummary: { pending: number };
  paused: boolean;
  speed: number;
};
type LifeEvent = {
  id: string;
  summary: string;
  simulatedAt: string;
  type: string;
};
type CapabilityStatus = {
  id: string;
  name: string;
  source: string;
  provides: string[];
  license: string;
  enabled: boolean;
  mode: "native" | "bridge" | "hybrid";
  status: "active" | "degraded" | "offline";
  lastRunAt: string | null;
  runCount: number;
  bridgeConfigured: boolean;
};
type CapabilityData = {
  version: number;
  integrations: CapabilityStatus[];
  world: {
    placeId: string;
    district: string;
    nearbyRelationshipIds: string[];
    lastMovedAt: string;
    places: Array<{ id: string; district: string; label: string }>;
  };
  plans: Array<{
    id: string;
    title: string;
    horizon: "today" | "week" | "life";
    status: string;
    reason: string;
  }>;
  socialFeed: Array<{
    id: string;
    actorName: string;
    content: string;
    simulatedAt: string;
  }>;
  body: {
    activeSurface: string;
    voiceEnabled: boolean;
    lastSpokenAt?: string;
  };
};
type MemoryRecord = {
  id: string;
  layer: "event" | "fact" | "reflection";
  content: string;
  importance: number;
  confidence: number;
  createdAt: string;
  tags: string[];
  source: string;
  sensitivity: "normal" | "private" | "secret";
  status: "active" | "superseded" | "retracted";
  factKey?: string;
  supersedesId?: string;
};
type MemoryResult = {
  score?: number;
  signals?: {
    lexical: number;
    importance: number;
    confidence: number;
    recency: number;
  };
  memory: MemoryRecord;
};

interface BrowserSpeechRecognition {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult:
    | ((event: {
        results: ArrayLike<{ 0: { transcript: string }; isFinal: boolean }>;
      }) => void)
    | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

type BrowserSpeechRecognitionConstructor = new () => BrowserSpeechRecognition;

const speechRecognitionConstructor = () =>
  (
    window as typeof window & {
      SpeechRecognition?: BrowserSpeechRecognitionConstructor;
      webkitSpeechRecognition?: BrowserSpeechRecognitionConstructor;
    }
  ).SpeechRecognition ||
  (
    window as typeof window & {
      webkitSpeechRecognition?: BrowserSpeechRecognitionConstructor;
    }
  ).webkitSpeechRecognition;

const activityNames: Record<string, string> = {
  sleeping: "睡眠中",
  waking: "刚刚醒来",
  breakfast: "吃早餐",
  commuting: "通勤中",
  working: "专注工作",
  lunch: "吃午餐",
  walking: "城市散步",
  socializing: "与朋友见面",
  creating: "个人创作",
  relaxing: "放松时间",
};
const needNames = {
  energy: "精力",
  hunger: "饱腹",
  mood: "心情",
  social: "社交",
  health: "健康",
};
const modeNames: Record<
  ViewMode,
  { icon: string; label: string; sub: string; status: string }
> = {
  pixel: { icon: "▦", label: "生活", sub: "像素世界总览", status: "可用" },
  avatar: {
    icon: "◉",
    label: "见面",
    sub: "AIRI 身体协议",
    status: "语音可用",
  },
  video: { icon: "◫", label: "通话", sub: "CyberVerse 语音", status: "可用" },
  society: {
    icon: "◎",
    label: "社会",
    sub: "OASIS 社会事件",
    status: "运行中",
  },
};

function PixelWorld({
  state,
  capabilities,
  moving,
  onMove,
}: {
  state: LifeState;
  capabilities: CapabilityData | null;
  moving: boolean;
  onMove: (placeId: string) => void;
}) {
  return (
    <div className={`world activity-${state.activity}`}>
      <div className="sky">
        <span className="sun" />
        <span className="cloud cloud-a" />
        <span className="cloud cloud-b" />
      </div>
      <div className="city">
        <i />
        <i />
        <i />
        <i />
        <i />
      </div>
      <div className="room">
        <div className="window">
          <span />
        </div>
        <div className="desk">
          <b />
          <em />
        </div>
        <div className="plant">♧</div>
        <div className="rug" />
        <div className="sofa" />
        <div className="lamp" />
        <div className="person">
          <span className="hair" />
          <span className="face" />
          <span className="body" />
          <span className="legs" />
        </div>
        <div className="thought">
          {activityNames[state.activity] || state.activity}
          <small>{state.location}</small>
        </div>
      </div>
      <div className="world-caption">
        <span className="live-dot" /> 她的生活正在继续
      </div>
      {capabilities && (
        <div className="world-places" aria-label="可前往的生活地点">
          {capabilities.world.places.map((place) => (
            <button
              key={place.id}
              className={
                capabilities.world.placeId === place.id ? "active" : ""
              }
              disabled={moving}
              onClick={() => onMove(place.id)}
            >
              <b>{place.label}</b>
              <small>{place.district}</small>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function AvatarView({
  voiceEnabled,
  onToggleVoice,
}: {
  voiceEnabled: boolean;
  onToggleVoice: () => void;
}) {
  return (
    <div className="special-view avatar-view">
      <div className="avatar-orbit">
        <div className="avatar-face">
          <span>晚</span>
        </div>
      </div>
      <div>
        <p className="eyebrow">AIRI ADAPTER</p>
        <h2>面对面交流模式</h2>
        <p>
          AIRI 身体协议已经接入 Life
          Core。当前先使用浏览器原生语音作为可运行身体， 配置 AIRI
          桥接地址后可把同一状态同步给 VRM / Live2D 舞台。
        </p>
        <button onClick={onToggleVoice}>
          {voiceEnabled ? "关闭苏晚语音" : "开启苏晚语音"}
        </button>
      </div>
    </div>
  );
}

function VideoView({
  onTranscript,
}: {
  onTranscript: (message: string) => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const mounted = useRef(true);
  const requestGeneration = useRef(0);
  const [active, setActive] = useState(false);
  const [pending, setPending] = useState(false);
  const [permissionError, setPermissionError] = useState("");
  const [listening, setListening] = useState(false);
  const recognition = useRef<BrowserSpeechRecognition | null>(null);
  const releaseStream = (target = stream.current) => {
    target?.getTracks().forEach((track) => track.stop());
    if (target === stream.current) stream.current = null;
    if (video.current?.srcObject === target) video.current.srcObject = null;
  };
  const stop = () => {
    requestGeneration.current += 1;
    releaseStream();
    if (mounted.current) {
      setActive(false);
      setPending(false);
    }
  };
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      requestGeneration.current += 1;
      releaseStream();
      recognition.current?.stop();
      recognition.current = null;
    };
  }, []);
  const start = async () => {
    if (pending) return;
    const requestId = ++requestGeneration.current;
    releaseStream();
    setActive(false);
    setPending(true);
    try {
      setPermissionError("");
      const acquired = await navigator.mediaDevices.getUserMedia({
        video: true,
        audio: false,
      });
      if (!mounted.current || requestId !== requestGeneration.current) {
        releaseStream(acquired);
        return;
      }
      stream.current = acquired;
      if (video.current) video.current.srcObject = acquired;
      setActive(true);
    } catch {
      if (mounted.current && requestId === requestGeneration.current) {
        setPermissionError(
          "摄像头没有开启。你可以继续使用其他模式，不会影响生活核心。",
        );
        setActive(false);
      }
    } finally {
      if (mounted.current && requestId === requestGeneration.current)
        setPending(false);
    }
  };
  const toggleListening = () => {
    if (listening) {
      recognition.current?.stop();
      return;
    }
    const Recognition = speechRecognitionConstructor();
    if (!Recognition) {
      setPermissionError(
        "当前浏览器不支持语音识别，请使用 Chrome 或直接输入文字。",
      );
      return;
    }
    const instance = new Recognition();
    instance.lang = "zh-CN";
    instance.interimResults = false;
    instance.continuous = false;
    instance.onresult = (event) => {
      const text = event.results[0]?.[0]?.transcript?.trim();
      if (text) onTranscript(text);
    };
    instance.onerror = () => {
      setPermissionError("没有识别到语音，请确认麦克风权限后重试。");
    };
    instance.onend = () => {
      setListening(false);
      recognition.current = null;
    };
    recognition.current = instance;
    setPermissionError("");
    setListening(true);
    instance.start();
  };
  return (
    <div className="special-view video-view">
      <div className="video-stage">
        <video ref={video} autoPlay muted playsInline />
        <div className="remote-person">
          苏晚
          <div className="audio-wave">
            <i />
            <i />
            <i />
            <i />
            <i />
          </div>
        </div>
      </div>
      <div>
        <p className="eyebrow">CYBERVERSE VOICE · 浏览器能力</p>
        <h2>实时语音交流模式</h2>
        <p>
          摄像头和麦克风均只在点击后申请权限。语音识别结果会走同一个聊天、
          记忆和人格核心；外部 CyberVerse 媒体服务仍保持隔离进程边界。
        </p>
        <div className="video-actions">
          <button
            onClick={active ? stop : start}
            disabled={pending}
            aria-busy={pending}
          >
            {pending
              ? "等待摄像头授权…"
              : active
                ? "停止本地预览"
                : "开启本地预览"}
          </button>
          <button onClick={toggleListening}>
            {listening ? "停止聆听" : "用语音和她说话"}
          </button>
        </div>
        {permissionError && (
          <p className="inline-error" role="alert">
            {permissionError}
          </p>
        )}
      </div>
    </div>
  );
}

function SocietyView({
  state,
  capabilities,
}: {
  state: LifeState;
  capabilities: CapabilityData | null;
}) {
  return (
    <div className="society-view">
      <div className="network">
        <div className="node main-node">苏晚</div>
        {state.relationships.map((r, i) => (
          <React.Fragment key={r.id}>
            <span className={`line line-${i}`} />
            <div className={`node node-${i}`}>
              <b>{r.name}</b>
              <small>
                {r.role} · 亲密 {Math.round(r.closeness)}
              </small>
            </div>
          </React.Fragment>
        ))}
      </div>
      <div className="society-copy">
        <p className="eyebrow">SOCIAL WORLD</p>
        <h2>她不是生活在真空里</h2>
        <p>
          OASIS 风格社会事件已经由低资源本地模拟器持续生成；配置外部桥接后，
          也可以批量接收独立 OASIS 服务的社会事件。
        </p>
        <div className="social-feed">
          {capabilities?.socialFeed.slice(0, 4).map((story) => (
            <article key={story.id}>
              <b>{story.actorName}</b>
              <span>{story.content}</span>
            </article>
          ))}
        </div>
      </div>
    </div>
  );
}

function App() {
  const [state, setState] = useState<LifeState | null>(null);
  const [events, setEvents] = useState<LifeEvent[]>([]);
  const [mode, setMode] = useState<ViewMode>("pixel");
  const [message, setMessage] = useState("");
  const [chat, setChat] = useState<Array<{ who: "me" | "her"; text: string }>>(
    [],
  );
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [authRequired, setAuthRequired] = useState(false);
  const [capabilities, setCapabilities] = useState<CapabilityData | null>(null);
  const [moving, setMoving] = useState(false);
  const [voiceEnabled, setVoiceEnabled] = useState(
    () => localStorage.getItem("suwan-browser-voice") === "true",
  );
  const [ownerToken, setOwnerToken] = useState(
    () => sessionStorage.getItem("suwan-owner-token") || "",
  );
  const [memoryQuery, setMemoryQuery] = useState("");
  const [memoryLayer, setMemoryLayer] = useState("");
  const [memoryResults, setMemoryResults] = useState<MemoryResult[]>([]);
  const [memoryLoading, setMemoryLoading] = useState(false);
  const [memoryLoaded, setMemoryLoaded] = useState(false);
  const [editingMemoryId, setEditingMemoryId] = useState("");
  const [memoryCorrection, setMemoryCorrection] = useState("");
  const [memoryReason, setMemoryReason] = useState("");
  const seenEventIds = useRef(new Set<string>());

  const acceptState = (next: LifeState) =>
    setState((current) =>
      !current || next.lifeMeta.revision > current.lifeMeta.revision
        ? next
        : current,
    );

  const mergeEvents = (incoming: LifeEvent[]) =>
    setEvents((current) => {
      const byId = new Map(current.map((event) => [event.id, event]));
      for (const event of incoming) {
        seenEventIds.current.add(event.id);
        if (!byId.has(event.id)) byId.set(event.id, event);
      }
      return [...byId.values()]
        .sort(
          (left, right) =>
            Date.parse(right.simulatedAt) - Date.parse(left.simulatedAt) ||
            right.id.localeCompare(left.id),
        )
        .slice(0, 30);
    });

  const prependEvent = (next: LifeEvent) => {
    if (seenEventIds.current.has(next.id)) return;
    mergeEvents([next]);
  };

  const apiFetch = (url: string, init: RequestInit = {}) =>
    fetch(url, {
      ...init,
      headers: {
        ...(init.headers || {}),
        ...(ownerToken ? { authorization: `Bearer ${ownerToken}` } : {}),
      },
    });

  const refreshCapabilities = () =>
    fetch("/api/capabilities")
      .then(async (response) => {
        if (!response.ok) throw new Error("能力层暂时无法连接");
        setCapabilities((await response.json()) as CapabilityData);
      })
      .catch(() => undefined);

  useEffect(() => {
    Promise.all([
      fetch("/api/state"),
      fetch("/api/events"),
      fetch("/api/auth"),
      fetch("/api/capabilities"),
    ])
      .then(
        async ([
          stateResponse,
          eventResponse,
          authResponse,
          capabilityResponse,
        ]) => {
          if (!stateResponse.ok || !eventResponse.ok)
            throw new Error("生活核心暂时无法连接");
          acceptState(await stateResponse.json());
          const initialEvents = (await eventResponse.json()) as LifeEvent[];
          mergeEvents(initialEvents);
          const auth = await authResponse.json();
          setAuthRequired(Boolean(auth.required));
          if (capabilityResponse.ok)
            setCapabilities(await capabilityResponse.json());
        },
      )
      .catch((cause) =>
        setError(
          cause instanceof Error ? cause.message : "生活核心暂时无法连接",
        ),
      );
    const stream = new EventSource("/api/stream");
    stream.addEventListener("open", () => {
      void fetch("/api/events?limit=200")
        .then(async (response) => {
          if (response.ok) mergeEvents((await response.json()) as LifeEvent[]);
        })
        .catch(() => undefined);
    });
    stream.addEventListener("state", (event) => {
      acceptState(JSON.parse((event as MessageEvent).data));
      void refreshCapabilities();
    });
    stream.addEventListener("event", (event) =>
      prependEvent(JSON.parse((event as MessageEvent).data)),
    );
    return () => stream.close();
  }, []);

  const clock = useMemo(
    () =>
      state
        ? new Intl.DateTimeFormat("zh-CN", {
            weekday: "long",
            hour: "2-digit",
            minute: "2-digit",
            month: "long",
            day: "numeric",
            timeZone: "Asia/Shanghai",
          }).format(new Date(state.simulatedAt))
        : "",
    [state?.simulatedAt],
  );
  const control = async (
    patch: Partial<Pick<LifeState, "paused" | "speed">>,
  ) => {
    setError("");
    const response = await apiFetch("/api/control", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": crypto.randomUUID(),
      },
      body: JSON.stringify(patch),
    });
    const data = await response.json();
    if (!response.ok) {
      setError(data.error || "控制更新失败");
      return;
    }
    acceptState(data);
  };
  const speak = (text: string) => {
    if (!voiceEnabled || !("speechSynthesis" in window)) return;
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = "zh-CN";
    utterance.rate = 0.95;
    utterance.pitch = 1.05;
    window.speechSynthesis.speak(utterance);
  };
  const sendMessage = async (raw: string) => {
    const text = raw.trim();
    if (!text || sending) return;
    setMessage("");
    setChat((c) => [...c, { who: "me", text }]);
    setSending(true);
    try {
      const response = await apiFetch("/api/chat", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": crypto.randomUUID(),
        },
        body: JSON.stringify({ message: text }),
      });
      const data = await response.json();
      if (!response.ok) {
        setError(data.error || "消息没有发送成功");
        setChat((c) => [
          ...c,
          { who: "her", text: data.error || "这次没有收到消息。" },
        ]);
        return;
      }
      setChat((c) => [...c, { who: "her", text: data.reply }]);
      speak(data.reply);
      if (data.state) acceptState(data.state);
      void refreshCapabilities();
    } catch {
      setError("网络连接中断，请稍后重试");
    } finally {
      setSending(false);
    }
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    await sendMessage(message);
  };
  const move = async (placeId: string) => {
    if (moving) return;
    setMoving(true);
    setError("");
    try {
      const response = await apiFetch("/api/world/move", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": crypto.randomUUID(),
        },
        body: JSON.stringify({ placeId }),
      });
      const data = await response.json();
      if (!response.ok) {
        setError(data.error || "移动失败");
        return;
      }
      if (data.state) acceptState(data.state);
      await refreshCapabilities();
    } catch {
      setError("世界连接中断，请稍后重试");
    } finally {
      setMoving(false);
    }
  };
  const toggleVoice = () => {
    setVoiceEnabled((current) => {
      const next = !current;
      localStorage.setItem("suwan-browser-voice", String(next));
      if (!next && "speechSynthesis" in window) window.speechSynthesis.cancel();
      return next;
    });
  };

  const saveToken = (value: string) => {
    const next = value.trim();
    setOwnerToken(next);
    if (next) sessionStorage.setItem("suwan-owner-token", next);
    else sessionStorage.removeItem("suwan-owner-token");
    setError("");
  };

  const loadMemories = async (event?: FormEvent) => {
    event?.preventDefault();
    if (authRequired && !ownerToken) {
      setError("请先输入所有者令牌，再打开私有记忆档案。");
      return;
    }
    setMemoryLoading(true);
    setError("");
    try {
      const parameters = new URLSearchParams({ limit: "40" });
      if (memoryQuery.trim()) parameters.set("q", memoryQuery.trim());
      if (memoryLayer) parameters.set("layer", memoryLayer);
      else if (!memoryQuery.trim()) parameters.set("status", "active");
      const response = await apiFetch(
        `/api/private/memories?${parameters.toString()}`,
      );
      const data = await response.json();
      if (!response.ok) {
        setError(data.error || "记忆档案暂时无法读取");
        return;
      }
      setMemoryResults(data.results || []);
      setMemoryLoaded(true);
    } catch {
      setError("记忆档案连接中断，请稍后重试");
    } finally {
      setMemoryLoading(false);
    }
  };

  const startMemoryCorrection = (memory: MemoryRecord) => {
    setEditingMemoryId(memory.id);
    setMemoryCorrection(memory.content);
    setMemoryReason("");
  };

  const submitMemoryCorrection = async (event: FormEvent, memoryId: string) => {
    event.preventDefault();
    if (!memoryCorrection.trim()) return;
    setMemoryLoading(true);
    setError("");
    try {
      const response = await apiFetch(
        `/api/private/memories/${encodeURIComponent(memoryId)}/correct`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "idempotency-key": crypto.randomUUID(),
          },
          body: JSON.stringify({
            content: memoryCorrection.trim(),
            reason: memoryReason.trim(),
          }),
        },
      );
      const data = await response.json();
      if (!response.ok) {
        setError(data.error || "记忆更正失败");
        return;
      }
      setEditingMemoryId("");
      setMemoryCorrection("");
      setMemoryReason("");
      await loadMemories();
    } catch {
      setError("记忆更正连接中断，请稍后重试");
    } finally {
      setMemoryLoading(false);
    }
  };

  if (!state)
    return (
      <div className="loading">
        <span>晚</span>
        <p>{error || "她的世界正在醒来…"}</p>
        {error && <button onClick={() => location.reload()}>重新连接</button>}
      </div>
    );
  return (
    <main>
      <header>
        <div className="brand">
          <div className="seal">晚</div>
          <div>
            <b>苏晚 Life OS</b>
            <span>一个灵魂，多种身体</span>
          </div>
        </div>
        <div className="clock">
          <span>{clock}</span>
          <b>
            {state.identity.city} · {state.location}
          </b>
        </div>
        <div className="controls">
          <label className="sr-only" htmlFor="life-speed">
            生活时间速度
          </label>
          <select
            id="life-speed"
            value={state.speed}
            onChange={(e) => control({ speed: Number(e.target.value) })}
          >
            <option value="1">现实速度</option>
            <option value="4">4× 时间</option>
            <option value="12">12× 时间</option>
            <option value="60">60× 时间</option>
          </select>
          <button
            className="round"
            aria-label={state.paused ? "继续生活时间" : "暂停生活时间"}
            onClick={() => control({ paused: !state.paused })}
          >
            {state.paused ? "▶" : "Ⅱ"}
          </button>
        </div>
      </header>
      {authRequired && (
        <section className="auth-bar">
          <div>
            <b>所有者保护已开启</b>
            <span>
              {ownerToken
                ? "本次浏览器会话已保存令牌"
                : "控制、聊天和审批需要所有者令牌"}
            </span>
          </div>
          <label>
            <span className="sr-only">所有者令牌</span>
            <input
              type="password"
              autoComplete="off"
              placeholder="输入 OWNER_TOKEN"
              defaultValue={ownerToken}
              onBlur={(event) => saveToken(event.target.value)}
            />
          </label>
        </section>
      )}
      {error && (
        <div className="error-banner" role="alert">
          {error}
        </div>
      )}
      <section className="mode-tabs" role="tablist" aria-label="苏晚的呈现方式">
        {(Object.keys(modeNames) as ViewMode[]).map((item) => (
          <button
            key={item}
            role="tab"
            aria-selected={mode === item}
            className={mode === item ? "active" : ""}
            onClick={() => setMode(item)}
          >
            <i>{modeNames[item].icon}</i>
            <span>
              <b>
                {modeNames[item].label}
                <em>{modeNames[item].status}</em>
              </b>
              <small>{modeNames[item].sub}</small>
            </span>
          </button>
        ))}
      </section>
      <div className="layout">
        <section className="stage">
          {mode === "pixel" && (
            <PixelWorld
              state={state}
              capabilities={capabilities}
              moving={moving}
              onMove={move}
            />
          )}
          {mode === "avatar" && (
            <AvatarView
              voiceEnabled={voiceEnabled}
              onToggleVoice={toggleVoice}
            />
          )}
          {mode === "video" && <VideoView onTranscript={sendMessage} />}
          {mode === "society" && (
            <SocietyView state={state} capabilities={capabilities} />
          )}
        </section>
        <aside className="profile">
          <div className="profile-head">
            <div className="mini-avatar">晚</div>
            <div>
              <h1>
                {state.identity.name}
                <span>{state.identity.age}</span>
              </h1>
              <p>{state.identity.occupation}</p>
            </div>
            <span className="status">
              {state.paused ? "时间暂停" : "生活中"}
            </span>
          </div>
          <p className="bio">{state.identity.bio}</p>
          <div className="needs">
            {Object.entries(state.needs).map(([key, value]) => (
              <div key={key}>
                <label>
                  {needNames[key as keyof typeof needNames]}
                  <b>{Math.round(value)}</b>
                </label>
                <span
                  role="progressbar"
                  aria-label={needNames[key as keyof typeof needNames]}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(value)}
                >
                  <i style={{ width: `${value}%` }} />
                </span>
              </div>
            ))}
          </div>
          <div className="memory-card">
            <span>连续生活</span>
            <b>
              {state.lifeMeta.totalDaysLived} 天 · {state.memorySummary.total}{" "}
              份记忆
            </b>
            <small>
              {state.memorySummary.lastReflectionDate
                ? `上次反思 ${state.memorySummary.lastReflectionDate}`
                : "第一份每日反思将在跨日后生成"}
              {state.approvalSummary.pending
                ? ` · ${state.approvalSummary.pending} 项待审批`
                : ""}
            </small>
          </div>
          <div className="money">
            <span>本月生活余额</span>
            <b>¥ {state.economy.balance.toLocaleString()}</b>
            <small>
              预算 ¥{state.economy.monthlyBudget.toLocaleString()} · 收入 ¥
              {state.economy.monthlyIncome.toLocaleString()}
            </small>
          </div>
        </aside>
        <section className="bottom-grid">
          <div className="panel goals">
            <div className="panel-title">
              <span>今天想认真完成</span>
              <b>{state.goals.today.length} 件事</b>
            </div>
            {state.goals.today.map((goal, i) => (
              <div className="goal" key={goal}>
                <i>{i + 1}</i>
                <span>{goal}</span>
              </div>
            ))}
            <div className="life-goal">人生方向 · {state.goals.life[0]}</div>
          </div>
          <div className="panel timeline">
            <div className="panel-title">
              <span>最近发生</span>
              <b>可回放事件流</b>
            </div>
            {events.length ? (
              events.slice(0, 5).map((event) => (
                <div className="event" key={event.id}>
                  <i />
                  <div>
                    <span>{event.summary}</span>
                    <small>
                      {new Date(event.simulatedAt).toLocaleTimeString("zh-CN", {
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </small>
                  </div>
                </div>
              ))
            ) : (
              <div className="empty">生活正在展开，新的事件会出现在这里。</div>
            )}
          </div>
          <div className="panel chat">
            <div className="panel-title">
              <span>和她说话</span>
              <b>{sending ? "正在思考" : "会检索相关记忆"}</b>
            </div>
            <div className="messages" aria-live="polite">
              {chat.length ? (
                chat.slice(-4).map((item, i) => (
                  <div key={i} className={`bubble ${item.who}`}>
                    {item.text}
                  </div>
                ))
              ) : (
                <div className="first-message">
                  她现在在{state.location}，你可以问她还记不记得以前说过的事。
                </div>
              )}
            </div>
            <form onSubmit={submit}>
              <label className="sr-only" htmlFor="chat-message">
                给苏晚的消息
              </label>
              <input
                id="chat-message"
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                maxLength={1000}
                placeholder="不是命令，是一次真实的交谈…"
              />
              <button disabled={sending}>发送</button>
            </form>
          </div>
          <div className="panel capability-panel">
            <div className="panel-title">
              <span>能力级接入</span>
              <b>
                {capabilities
                  ? `${capabilities.integrations.filter((item) => item.status === "active").length}/8 运行`
                  : "正在连接"}
              </b>
            </div>
            <div className="capability-grid">
              {capabilities?.integrations.map((item) => (
                <article key={item.id}>
                  <i
                    className={`capability-dot status-${item.status}`}
                    aria-label={item.status}
                  />
                  <div>
                    <b>{item.name}</b>
                    <small>
                      {item.provides.join(" · ")} ·{" "}
                      {item.bridgeConfigured ? "外部桥接已配置" : "本地能力"}
                    </small>
                  </div>
                </article>
              ))}
            </div>
          </div>
          <div className="panel memory-vault">
            <div className="panel-title">
              <span>长期记忆档案</span>
              <b>
                {memoryLoaded
                  ? `${memoryResults.length} 条结果`
                  : "仅所有者可见"}
              </b>
            </div>
            <form className="memory-search" onSubmit={loadMemories}>
              <label>
                <span className="sr-only">搜索长期记忆</span>
                <input
                  value={memoryQuery}
                  onChange={(event) => setMemoryQuery(event.target.value)}
                  placeholder="搜索她记得的事实、事件或反思…"
                  maxLength={500}
                />
              </label>
              <label>
                <span className="sr-only">记忆类型</span>
                <select
                  value={memoryLayer}
                  onChange={(event) => setMemoryLayer(event.target.value)}
                >
                  <option value="">全部类型</option>
                  <option value="fact">事实</option>
                  <option value="event">事件</option>
                  <option value="reflection">反思</option>
                </select>
              </label>
              <button disabled={memoryLoading}>
                {memoryLoading
                  ? "读取中…"
                  : memoryLoaded
                    ? "重新检索"
                    : "打开档案"}
              </button>
            </form>
            {memoryLoaded && (
              <div className="memory-results">
                {memoryResults.length ? (
                  memoryResults.map(({ memory, score, signals }) => (
                    <article key={memory.id}>
                      <div className="memory-meta">
                        <span>
                          {memory.layer === "fact"
                            ? "事实"
                            : memory.layer === "reflection"
                              ? "反思"
                              : "事件"}
                        </span>
                        <span>
                          {memory.sensitivity === "normal"
                            ? "普通"
                            : memory.sensitivity === "private"
                              ? "私密"
                              : "机密"}
                        </span>
                        {typeof score === "number" && (
                          <span
                            title={
                              signals
                                ? `词法 ${Math.round(signals.lexical * 100)}%`
                                : ""
                            }
                          >
                            匹配 {Math.round(score * 100)}%
                          </span>
                        )}
                        <time>
                          {new Date(memory.createdAt).toLocaleDateString(
                            "zh-CN",
                          )}
                        </time>
                      </div>
                      <p>{memory.content}</p>
                      {editingMemoryId === memory.id ? (
                        <form
                          className="memory-correction"
                          onSubmit={(event) =>
                            submitMemoryCorrection(event, memory.id)
                          }
                        >
                          <textarea
                            value={memoryCorrection}
                            onChange={(event) =>
                              setMemoryCorrection(event.target.value)
                            }
                            maxLength={1000}
                            aria-label="更正后的事实"
                          />
                          <input
                            value={memoryReason}
                            onChange={(event) =>
                              setMemoryReason(event.target.value)
                            }
                            maxLength={300}
                            placeholder="更正原因（可选）"
                          />
                          <div>
                            <button disabled={memoryLoading}>保存更正</button>
                            <button
                              type="button"
                              onClick={() => setEditingMemoryId("")}
                            >
                              取消
                            </button>
                          </div>
                        </form>
                      ) : (
                        memory.layer === "fact" &&
                        memory.status === "active" && (
                          <button
                            className="memory-edit"
                            onClick={() => startMemoryCorrection(memory)}
                          >
                            更正这条事实
                          </button>
                        )
                      )}
                    </article>
                  ))
                ) : (
                  <div className="empty">没有找到符合条件的记忆。</div>
                )}
              </div>
            )}
          </div>
        </section>
      </div>
      <footer>
        <span>本地优先 · 连续人格 · 可解释事件</span>
        <span>N.E.K.O / AIRI / AI Town / Letta / OASIS 等八项能力层</span>
      </footer>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
