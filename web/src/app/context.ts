/** What the signed-in screens share: the caller, the organisation's public facts. */
import { createContext, useContext } from 'react';

export interface Me {
  kind: 'user' | 'service-account';
  id: string;
  name: string | null;
  email?: string;
  role: 'Reader' | 'Contributor' | 'Approver' | 'Admin';
}

export interface PublicOrganisation {
  name: string;
  status: 'active' | 'suspended';
  hosted: boolean;
  setupOpen: boolean;
}

export interface AppContextValue {
  me: Me;
  organisation: PublicOrganisation;
}

export const AppContext = createContext<AppContextValue | null>(null);

export function useApp() {
  const value = useContext(AppContext);
  if (!value) throw new Error('useApp outside the signed-in app');
  return value;
}

const RANK = { Reader: 0, Contributor: 1, Approver: 2, Admin: 3 } as const;
/** Contributors and above propose (BR2.2). */
export const canPropose = (me: Me) => RANK[me.role] >= RANK.Contributor;
export const isAdmin = (me: Me) => me.role === 'Admin';
