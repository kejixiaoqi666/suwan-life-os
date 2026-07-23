export type ViewMode = "pixel" | "avatar" | "video" | "society";

export type ActivityName =
  | "sleeping"
  | "waking"
  | "breakfast"
  | "commuting"
  | "working"
  | "lunch"
  | "walking"
  | "socializing"
  | "creating"
  | "relaxing";

export interface Needs {
  energy: number;
  hunger: number;
  mood: number;
  social: number;
  health: number;
}

export interface Relationship {
  id: string;
  name: string;
  role: string;
  closeness: number;
  trust: number;
  lastInteraction: string;
  familiarity: number;
  tension: number;
  interactionCount: number;
  sharedDays: number;
}

export interface Memory {
  id: string;
  layer: "event" | "fact" | "reflection";
  content: string;
  importance: number;
  confidence: number;
  createdAt: string;
  tags: string[];
  source: "conversation" | "life" | "reflection" | "system";
  sensitivity: "normal" | "private" | "secret";
  status: "active" | "superseded" | "retracted";
  factKey?: string;
  supersedesId?: string;
  lastAccessedAt?: string;
  accessCount?: number;
}

export interface ApprovalRequest {
  id: string;
  capability: string;
  action: string;
  reason: string;
  risk: "low" | "medium" | "high";
  status: "pending" | "approved" | "rejected" | "expired";
  createdAt: string;
  expiresAt?: string;
  decidedAt?: string;
}

export interface LifeEvent {
  id: string;
  type:
    | "activity"
    | "conversation"
    | "relationship"
    | "reflection"
    | "system"
    | "proactive"
    | "social"
    | "world"
    | "capability";
  summary: string;
  at: string;
  simulatedAt: string;
}

export type CapabilityId =
  | "neko"
  | "airi"
  | "ai-town"
  | "generative-agents"
  | "letta"
  | "cyberverse"
  | "elophanto"
  | "oasis";

export interface CapabilityRuntime {
  id: CapabilityId;
  enabled: boolean;
  mode: "native" | "bridge" | "hybrid";
  status: "active" | "degraded" | "offline";
  lastRunAt?: string;
  runCount: number;
  lastError?: string;
}

export interface SocialStory {
  id: string;
  actorId: string;
  actorName: string;
  kind: "message" | "post" | "encounter" | "city";
  content: string;
  createdAt: string;
  simulatedAt: string;
  reactions: number;
}

export interface PlanItem {
  id: string;
  title: string;
  horizon: "today" | "week" | "life";
  status: "planned" | "active" | "done" | "paused";
  reason: string;
  createdAt: string;
}

export interface IntegratedCapabilities {
  runtimes: Record<CapabilityId, CapabilityRuntime>;
  affect: {
    valence: number;
    arousal: number;
    agency: number;
    loneliness: number;
    lastProactiveAt?: string;
  };
  world: {
    placeId: string;
    district: string;
    nearbyRelationshipIds: string[];
    lastMovedAt: string;
  };
  plans: PlanItem[];
  socialFeed: SocialStory[];
  body: {
    activeSurface: "pixel" | "browser-voice" | "airi" | "cyberverse";
    voiceEnabled: boolean;
    lastSpokenAt?: string;
  };
}

export interface LifeState {
  version: 3;
  identity: {
    id: string;
    name: string;
    age: number;
    occupation: string;
    city: string;
    home: string;
    bio: string;
  };
  personality: {
    openness: number;
    conscientiousness: number;
    extraversion: number;
    agreeableness: number;
    sensitivity: number;
    values: string[];
  };
  simulatedAt: string;
  activity: ActivityName;
  location: string;
  needs: Needs;
  economy: {
    balance: number;
    monthlyIncome: number;
    monthlyBudget: number;
  };
  relationships: Relationship[];
  memories: Memory[];
  goals: {
    today: string[];
    week: string[];
    life: string[];
  };
  lifeMeta: {
    currentDateKey: string;
    lastReflectionDate?: string;
    lastRealTickAt: string;
    totalDaysLived: number;
    totalMemories: number;
    revision: number;
  };
  capabilities: IntegratedCapabilities;
  approvals: ApprovalRequest[];
  viewMode: ViewMode;
  paused: boolean;
  speed: number;
  lastUpdatedAt: string;
}
