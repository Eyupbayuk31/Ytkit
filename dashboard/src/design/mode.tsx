import { createContext, useContext, type ReactNode } from 'react';

/**
 * Simple interface vs. developer options.
 *
 * The simple interface is the default: four menu items and eight settings rows, everything else
 * runs on smart defaults. "Geliştirici seçenekleri" (UserSettings.developerMode) reveals the
 * advanced pages and settings. Switching it off only hides them again; no value is reset.
 * Hiding logic lives here so page files only wrap advanced parts in <DevOnly>.
 */
const ModeContext = createContext<{ developer: boolean }>({ developer: false });

export function ModeProvider({ developer, children }: { developer: boolean; children: ReactNode }) {
  return <ModeContext.Provider value={{ developer }}>{children}</ModeContext.Provider>;
}

export function useMode(): { developer: boolean; simple: boolean } {
  const { developer } = useContext(ModeContext);
  return { developer, simple: !developer };
}

/** Renders its children only when developer options are on. */
export function DevOnly({ children }: { children: ReactNode }) {
  return useMode().developer ? <>{children}</> : null;
}
