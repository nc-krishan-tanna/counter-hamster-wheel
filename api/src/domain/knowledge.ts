/**
 * The knowledge operations routes and MCP tools call (review R-02, security design: "Every
 * knowledge query runs with the organisation set"). Each operation is bound here to the database
 * handle, and each one runs its queries inside `withOrganisation` for the principal's
 * organisation, so `routes/` and `mcp/` never hold a raw `Db`.
 */
import type { Principal } from '../access/principal.ts';
import type { Db } from '../db/pool.ts';
import { decide } from './decide.ts';
import { propose, type ProposeOptions } from './propose.ts';
import {
  getVisibleProposal,
  graph,
  itemLinks,
  itemVersions,
  listItemsPage,
  listVisibleProposals,
  readItem,
  searchKnowledge,
  typeDefinitions,
} from './read.ts';

type Bound<F> = F extends (db: Db, principal: Principal, ...rest: infer R) => infer T
  ? (principal: Principal, ...rest: R) => T
  : never;

export interface Knowledge {
  readItem: Bound<typeof readItem>;
  itemVersions: Bound<typeof itemVersions>;
  listItemsPage: Bound<typeof listItemsPage>;
  searchKnowledge: Bound<typeof searchKnowledge>;
  listVisibleProposals: Bound<typeof listVisibleProposals>;
  getVisibleProposal: Bound<typeof getVisibleProposal>;
  propose: Bound<typeof propose>;
  decide: Bound<typeof decide>;
  // U3
  itemLinks: Bound<typeof itemLinks>;
  graph: Bound<typeof graph>;
  typeDefinitions: Bound<typeof typeDefinitions>;
}

/** U6: with a queue, every proposal raised publishes its `proposal.reassess` job (BR4.1). */
export function createKnowledge(db: Db, queue?: ProposeOptions['queue']): Knowledge {
  return {
    readItem: (p, ...a) => readItem(db, p, ...a),
    itemVersions: (p, ...a) => itemVersions(db, p, ...a),
    listItemsPage: (p, ...a) => listItemsPage(db, p, ...a),
    searchKnowledge: (p, ...a) => searchKnowledge(db, p, ...a),
    listVisibleProposals: (p, ...a) => listVisibleProposals(db, p, ...a),
    getVisibleProposal: (p, ...a) => getVisibleProposal(db, p, ...a),
    propose: (p, input, options) =>
      propose(db, p, input, { ...(queue ? { queue } : {}), ...options }),
    decide: (p, ...a) => decide(db, p, ...a),
    itemLinks: (p, ...a) => itemLinks(db, p, ...a),
    graph: (p, ...a) => graph(db, p, ...a),
    typeDefinitions: (p) => typeDefinitions(db, p),
  };
}
