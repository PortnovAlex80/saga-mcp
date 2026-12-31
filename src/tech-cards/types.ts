/** The only user-authored production definitions. All materials are UTF-8 text. */
export interface ProductCard {
  id: string;
  inputs: string[];
  outputs: string[];
  processes: string[];
}
export interface ProcessCard {
  id: string;
  operations: Operation[];
}
export interface Operation {
  id: string;
  input: string[];
  skill: string;
  output: string;
  check: Check[];
  executor: 'speed' | 'manual' | 'automatic';
}
export type Check =
  | { kind: 'nonempty' }
  | { kind: 'contains'; value: string }
  | { kind: 'json'; required: string[] }
  | { kind: 'sameFields'; input: string; fields: string[] }
  | { kind: 'equalsInput'; input: string };
export interface Cards {
  product: ProductCard;
  processes: ProcessCard[];
}
export interface Step extends Operation { process: string }
export interface Plan { product: ProductCard; steps: Step[] }
export type Status = 'WAITING' | 'READY' | 'RUNNING' | 'REVIEW' | 'BLOCKED' | 'DONE';
export interface Row {
  id: string;
  process: string;
  status: Status;
  output: string;
  revision?: number;
  reason: string;
  next: string;
  owner: string;
}
export interface Job {
  id: string;
  token: string;
  skill: string;
  output: string;
  inputs: Record<string, string>;
  feedback: string[];
  previous?: string;
}
