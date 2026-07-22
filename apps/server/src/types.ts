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
}

export interface Memory {
  id: string;
  layer: "event" | "fact" | "reflection";
  content: string;
  importance: number;
  createdAt: string;
  tags: string[];
}

export interface LifeEvent {
  id: string;
  type: "activity" | "conversation" | "relationship" | "reflection" | "system";
  summary: string;
  at: string;
  simulatedAt: string;
}

export interface LifeState {
  version: 1;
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
  viewMode: ViewMode;
  paused: boolean;
  speed: number;
  lastUpdatedAt: string;
}
