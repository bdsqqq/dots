/**
 * shared cost contract for tool result details.
 *
 * any tool that incurs costs includes `cost: number` in its
 * details object.
 *
 * sub-agent tools satisfy this via SingleResult & ToolCostDetails.
 * direct-cost tools (web_search) return { cost } directly.
 */

export interface ToolCostDetails {
  cost: number;
}
