export type MentionKind = "commit" | "session";

export interface MentionToken {
  kind: MentionKind;
  raw: string;
  value: string;
  start: number;
  end: number;
}

export interface MentionPrefix {
  raw: string;
  start: number;
  end: number;
  familyQuery: string;
  kind: MentionKind | null;
  valueQuery: string;
  hasSlash: boolean;
}

export interface ResolvedCommitMention {
  sha: string;
  shortSha: string;
  subject: string;
  committedAt: string;
}
