import { createContext, useContext } from 'react';

/** The signed-in account: { user, setUser }. */
export const SessionContext = createContext(null);
export const useSession = () => useContext(SessionContext);
export const useIsAdmin = () => useSession().user?.role === 'admin';

/** The VPS, website or Minecraft server whose pages are open: { data, error, reload, base }. */
export const ResourceContext = createContext(null);
export const useResource = () => useContext(ResourceContext);
