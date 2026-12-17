import React, { useMemo, useState } from 'react';
import type { Show } from '../../types';
import { selectComingBack } from '../../features/watchlist/comingBack';
import type { SeriesCardAction } from './SeriesEpisodeCard';
import { UpcomingShowCard } from './UpcomingShowCard';
import { HomeLayoutSwitch } from './HomeLayoutSwitch';
import { LoadMore } from './HomeLoadMore';

interface Props {
  shows: Show[];
  today: string;
  onOpen: (id: string, type?: 'tv' | 'movie') => void;
  onEpisode: (show: Show, season: number, episode: number) => void;
  actions: (show: Show) => SeriesCardAction[];
  onUpcoming?: () => void;
}

/**
 * « Ça revient » : section de l'accueil entre « Continuer à regarder » et « Nouveautés », masquée si vide.
 * Retour terrain du 03/12 : même présentation que les autres sections d'À regarder (titre, compteur, bascule
 * carrousel/liste) et mêmes cartes que l'onglet À venir (affiche, épisode, date, « J-N » et sa cloche).
 */
export function ComingBackRail({ shows, today, onOpen, onEpisode, actions, onUpcoming }: Props) {
  const items = useMemo(() => selectComingBack(shows, today), [shows, today]);
  const [list, setList] = useState(false);
  if (!items.length) return null;
  const all = onUpcoming && <LoadMore previews={[]} remainingCount={1} onLoad={onUpcoming} tile={!list} label="Tout À venir" />;
  return <section className="home-series-section coming-back" aria-labelledby="home-section-coming-back">
    <header className="home-section-heading">
      <h2 id="home-section-coming-back"><span className="home-section-name">Bientôt disponible</span><span className="home-count">{items.length}</span></h2>
      <HomeLayoutSwitch label="Bientôt disponible" list={list} onChange={setList} />
    </header>
    <div className={list ? 'home-series-list' : 'home-series-rail'} id="home-series-coming-back">
      {items.map(item => <div key={item.show.id} data-coming-back={item.kind} data-behind={item.behind || undefined}>
        <UpcomingShowCard show={item.show} episode={item.episode} layout={list ? 'list' : 'rail'} note={item.behind ? `${item.behind} à rattraper` : undefined} onShowClick={onOpen} onEpisodeClick={onEpisode} actions={actions(item.show)} />
      </div>)}
      {!list && all}
    </div>
    {list && all}
  </section>;
}
