/* Реестр OLAP-кубов (Semantic Layer в @erp/db). */
import type { OlapCubeMeta, OlapQueryInput, OlapQueryResult } from '@erp/shared';
import type { Db } from '../client';
export { runOlapDrilldown } from './drilldown';
import { FINANCE_CUBE_META, queryFinanceCube } from './finance';
import { PRODUCTION_CUBE_META, queryProductionCube } from './production';
import { querySalesCube, SALES_CUBE_META } from './sales';

export function listOlapCubes(seeCost: boolean): OlapCubeMeta[] {
  const cubes = [SALES_CUBE_META, FINANCE_CUBE_META, PRODUCTION_CUBE_META];
  return cubes.map(c => ({
    ...c,
    measures: c.measures.filter(m => seeCost || !m.costOnly),
    defaultMeasures: c.defaultMeasures.filter(k => {
      const meta = c.measures.find(m => m.key === k);
      return meta ? seeCost || !meta.costOnly : false;
    }),
  }));
}

export async function runOlapQuery(db: Db, workspaceId: string, input: OlapQueryInput, seeCost: boolean): Promise<OlapQueryResult> {
  switch (input.cube) {
    case 'sales':
      return querySalesCube(db, workspaceId, input, seeCost);
    case 'finance':
      return queryFinanceCube(db, workspaceId, input);
    case 'production':
      return queryProductionCube(db, workspaceId, input, seeCost);
  }
}
