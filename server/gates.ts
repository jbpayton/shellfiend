// The five gates. Every boundary crossing, whether it arrives at the proxy or at the capability broker, is
// described as a Crossing and passed through here. "free" and "logged" let it through, "never" refuses it, and
// "cleared" and "approval" stop it until it is approved: by a deciding agent, by the user, or, if the user said so, by nobody.
import { approvals, cells, setCellState } from "./registry.ts";
import { emit, newId, now } from "./store.ts";
import { clear } from "./clearance.ts";
import { effective } from "./policy.ts";
import { whoDecides } from "./deciders.ts";
import type { Approval, Cell, Crossing, GateLevel, Machine } from "./types.ts";

export interface GateOutcome { allowed: boolean; by: "policy" | "agent" | "user"; level: GateLevel; reason: string; approval_id?: string; agent?: string }

const waiting = new Map<string, (decision: { decision: Approval["decision"]; note: string }) => void>();

export async function passGate(configured: GateLevel, crossing: Crossing, cell: Cell | null, machine: Machine | null): Promise<GateOutcome> {
  const allowedForTheTask = !!crossing.key_for_the_task && !!cell?.task_grants.includes(crossing.key_for_the_task) && (configured === "cleared" || configured === "approval");
  const level = allowedForTheTask ? "logged" : effective(cell, crossing.key, configured);
  const where = { machine_id: machine?.id ?? cell?.machine_id ?? null, cell_id: cell?.id ?? null };
  if (level === "free" || level === "logged") {
    const why = level === configured ? "" : allowedForTheTask || cell?.task_grants.includes(crossing.key) ? "The user allowed this for this task." : "The user set this type of request to go through, and nobody is asked.";
    return { allowed: true, by: "policy", level, reason: why };
  }
  if (level === "never") {
    emit("boundary.denied", `Denied: ${crossing.title}`, where, { crossing, level });
    return { allowed: false, by: "policy", level, reason: `This is set to "never" for this workcell: ${crossing.title}.` };
  }
  // Someone decides: a deciding agent if the user handed this kind of request to one, otherwise the user.
  const { agent } = whoDecides(cell, crossing.key, level);
  let clearance: Approval["clearance"] = null;
  if (agent) {
    emit("clearance.started", `${agent.name} decides: ${crossing.title}`, where, { crossing, agent: agent.id });
    clearance = await clear(agent, crossing, cell, machine);
    if (clearance.verdict !== "ask_human") {
      const allowed = clearance.verdict === "allow";
      // Kept with the decisions the user made, so what an agent decided in their place can be read back the same way.
      const record = approvals.save({
        id: newId("ap"), cell_id: cell?.id ?? null, machine_id: where.machine_id, crossing, level, clearance,
        status: allowed ? "allowed" : "denied", decision: allowed ? "allow_once" : "deny", decided_by: agent.id, note: clearance.reason, created_at: now(), decided_at: now(),
      });
      emit(allowed ? "clearance.allowed" : "clearance.denied", `${agent.name} ${allowed ? "allowed" : "stopped"}: ${crossing.title}. ${clearance.reason}`, where, { crossing, clearance, approval_id: record.id });
      return { allowed, by: "agent", agent: agent.name, level, approval_id: record.id, reason: allowed ? clearance.reason : `${agent.name}, which decides this for the user, stopped it: ${clearance.reason}` };
    }
  }
  // The user decides.
  const approval: Approval = {
    id: newId("ap"), cell_id: cell?.id ?? null, machine_id: where.machine_id, crossing, level, clearance,
    status: "pending", decision: null, decided_by: null, note: "", created_at: now(), decided_at: null,
  };
  approvals.save(approval);
  emit("approval.requested", `Waiting for approval: ${crossing.title}`, where, { approval_id: approval.id, crossing, clearance });
  const before = cell?.state;
  if (cell && cell.state === "running") setCellState(cell, "waiting", `${cell.name} waits for approval: ${crossing.title}`, { waiting_on: approval.id });
  const answer = await new Promise<{ decision: Approval["decision"]; note: string }>((resolve) => waiting.set(approval.id, resolve));
  waiting.delete(approval.id);
  const current = cell ? cells.get(cell.id) : null;
  if (current && current.waiting_on === approval.id) {
    // A workcell paused while it waited stays paused; it only stops waiting.
    setCellState(current, current.state === "waiting" ? "running" : current.state, `${current.name} resumed after the decision`, { waiting_on: null });
  }
  if (answer.decision === "deny" || !answer.decision) {
    return { allowed: false, by: "user", level, approval_id: approval.id, reason: `The user denied this${answer.note ? `: ${answer.note}` : "."}` };
  }
  return { allowed: true, by: "user", level, approval_id: approval.id, reason: answer.note || "The user allowed this." };
}

export function decideApproval(id: string, decision: NonNullable<Approval["decision"]>, note = "", by: Approval["decided_by"] = "user"): Approval {
  const approval = approvals.get(id);
  if (!approval) throw new Error(`there is no approval ${id}`);
  if (approval.status !== "pending") throw new Error(`the approval ${id} is already ${approval.status}`);
  approval.status = decision === "deny" ? "denied" : "allowed";
  approval.decision = decision;
  approval.decided_by = by;
  approval.note = note;
  approval.decided_at = now();
  approvals.save(approval);
  const cell = approval.cell_id ? cells.get(approval.cell_id) : undefined;
  const keyForTheTask = approval.crossing.key_for_the_task ?? approval.crossing.key;
  if (decision === "allow_for_task" && cell && !cell.task_grants.includes(keyForTheTask)) {
    cell.task_grants.push(keyForTheTask);
    cells.save(cell);
  }
  const words = { allow_once: "Allowed once", allow_for_task: "Allowed for this task", deny: "Denied" }[decision];
  emit("approval.decided", `${words}: ${approval.crossing.title}${note ? ` (${note})` : ""}`, { machine_id: approval.machine_id, cell_id: approval.cell_id }, { approval_id: id, decision, by, key: approval.crossing.key });
  waiting.get(id)?.({ decision, note });
  return approval;
}

/** Deny everything a workcell is waiting on, e.g. because it was killed. */
export function abandonApprovals(cellId: string, why: string): void {
  for (const approval of approvals.all()) {
    if (approval.cell_id === cellId && approval.status === "pending") decideApproval(approval.id, "deny", why, "policy");
  }
}

/** Approvals left pending by a previous run of the control plane can no longer be answered. */
export function expireStaleApprovals(): void {
  for (const approval of approvals.all()) {
    if (approval.status === "pending" && !waiting.has(approval.id)) {
      approval.status = "expired";
      approval.decided_at = now();
      approvals.save(approval);
    }
  }
}
