import type { DevelopmentTaskGraphItem, DevelopmentTaskGraphSnapshot } from './development-schemas.js';

/** Project the same accepted context onto implementation and verification desks. */
export function developmentWorkItems(graph: DevelopmentTaskGraphSnapshot, items: readonly DevelopmentTaskGraphItem[]) {
  return items.map(item => ({
    ...item,
    architectureAmendments: graph.architectureAmendments ?? [],
    scenarioSteps: graph.scenarioMap?.steps.filter(step => item.scenarioStepKeys?.includes(step.key)) ?? [],
  }));
}
