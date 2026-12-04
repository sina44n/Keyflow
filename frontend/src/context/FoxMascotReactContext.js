import { createContext, useContext } from 'react';
import { FOX_EXPRESSIONS } from '../utils/foxMascotAssets';

export const FoxMascotContext = createContext({
  mascotState: FOX_EXPRESSIONS.O01,
  launcherState: FOX_EXPRESSIONS.O01,
  activitySummary: null,
  activeSession: null,
  triggerFoxEvent: () => {},
  notifySessionCompleted: () => {},
  setPracticeContext: () => {},
  clearPracticeContext: () => {},
  dismissWelcomeBack: () => {},
  dismissTransient: () => {},
  acknowledgeStreakLoss: () => {},
});

export const useFoxMascot = () => useContext(FoxMascotContext);
