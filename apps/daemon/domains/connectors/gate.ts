import { PendingApprovals, type PendingApproval } from "./approvals.js";
import { answerOf, type AnsweredApproval } from "./answers.js";
import type { ApprovalGatePort, ApprovedCall, ApprovedCallOutcome } from "./connector-plane.js";
import type { ConnectorManager } from "./manager.js";
import { Work } from "./work.js";

const ANSWER_KEPT_MS = 60_000;

export interface ConnectorGateOpts {
  connectors: Pick<ConnectorManager, "callChecked">;
  now: () => number;
}

export class ConnectorGate implements ApprovalGatePort {
  readonly pending: PendingApprovals;
  readonly work = new Work();
  private readonly answered = new Map<string, { answer: AnsweredApproval; at: number }>();

  constructor(private readonly o: ConnectorGateOpts) {
    this.pending = new PendingApprovals(o.now);
  }

  run(call: ApprovedCall, deadlineMs: number): Promise<ApprovedCallOutcome> {
    return this.work.during(() =>
      this.o.connectors.callChecked(call.connectorId, call.toolName, call.arguments, { allowAsk: true, deadlineMs, instance: call.connectorInstance ?? null }),
    );
  }

  allowedOnCard(approval: PendingApproval, outcome: ApprovedCallOutcome): void {
    if (approval.threadId !== undefined) this.answered.set(approval.threadId, { answer: answerOf(approval, outcome), at: this.o.now() });
  }

  takeAnswered(threadId: string | undefined): AnsweredApproval | undefined {
    const found = threadId === undefined ? undefined : this.answered.get(threadId);
    if (threadId !== undefined) this.answered.delete(threadId);
    return found && this.o.now() - found.at < ANSWER_KEPT_MS ? found.answer : undefined;
  }
}
