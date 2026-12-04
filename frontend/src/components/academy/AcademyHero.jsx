import React from 'react';
import { ProgressStats } from './ProgressStats';
import { useI18n } from '../../i18n/I18nContext';
import { useFoxMascot } from '../../context/FoxMascotReactContext';
import { FoxMascot } from '../common/FoxMascot';

/**
 * AcademyHero
 * =========================================================================
 * Header dashboard section inspired by Reference B.
 * Left: Typography with glowing red accent.
 * Right: 3 compact statistics cards.
 */
export const AcademyHero = ({
  overallProgress = 0,
  completedUnits = 0,
  totalUnits = 0,
  streak = 0,
  accuracy = 0,
  accuracyChange = null,
}) => {
  const { t } = useI18n();
  const { mascotState } = useFoxMascot();
  return (
    <section className="flex flex-col lg:flex-row items-start lg:items-center justify-between gap-6 pt-2 pb-6 border-b border-[var(--border)]">
      {/* Left Typography */}
      <div className="max-w-xl space-y-2.5">
        <div className="inline-flex items-center gap-2">
          <span className="text-xs font-mono font-bold tracking-widest text-[var(--accent)] uppercase">
            {t('nav.academy')}
          </span>
          <span className="w-6 h-[1px] bg-[var(--accent)]/40" />
        </div>

        <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight text-[var(--text-primary)] leading-tight">
          {t('academy.title')}
        </h1>

        <p className="text-sm text-[var(--text-secondary)] leading-relaxed">
          {t('academy.subtitle')}
        </p>

        <FoxMascot
          expression={mascotState}
          size="xs"
          showCaption={true}
          className="pt-1 px-2.5 py-1.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border)] max-w-md"
        />
      </div>

      {/* Right Stats Stack */}
      <ProgressStats
        overallProgress={overallProgress}
        completedUnits={completedUnits}
        totalUnits={totalUnits}
        streak={streak}
        accuracy={accuracy}
        accuracyChange={accuracyChange}
      />
    </section>
  );
};
