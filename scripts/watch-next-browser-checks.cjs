const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');
const { execFileSync } = require('node:child_process');
async function buildWatchNextHarness(root) {
  const dist = path.join(root, 'dist');
  const ports = path.join(root, 'tests/fixtures/watchNext18cRuntime.ts');
  await esbuild.build({ entryPoints: [path.join(root, 'tests/fixtures/watchNext18c.tsx')], outfile: path.join(dist, '__seenit-watch-next.js'), bundle: true, platform: 'browser', format: 'iife', target: ['chrome120'], logLevel: 'silent',
    plugins: [{ name: 'watch-next-ports', setup(builder) {
      if (process.env.SEENIT_LAYOUT_BASELINE) builder.onLoad({filter:/[\\/]screens[\\/]WatchNextSection\.tsx$/}, args => ({contents:execFileSync('git',['show',`${process.env.SEENIT_LAYOUT_BASELINE}:src/screens/WatchNextSection.tsx`],{cwd:root,encoding:'utf8'}),loader:'tsx',resolveDir:path.dirname(args.path)}));
      builder.onResolve({ filter: /^firebase\/firestore$|\/(?:favoritePeopleStore|useShows|firebase|tmdb|showsStore|logStore|plexAvailability)$/ }, () => ({ path: ports }));
    } }],
  });
  const css = fs.readdirSync(path.join(dist, 'assets')).filter(file => file.endsWith('.css'));
  fs.writeFileSync(path.join(dist, '__seenit-watch-next.html'), `<!doctype html><html lang="fr"><head><meta name="viewport" content="width=device-width,initial-scale=1">${css.map(file => `<link rel="stylesheet" href="/assets/${file}">`).join('')}<link rel="stylesheet" href="/__seenit-watch-next.css"><style>body{background:#08080c;color:white;margin:0}</style></head><body><div id="root"></div><script>window.__watch18cErrors=[];window.addEventListener('error',e=>window.__watch18cErrors.push(e.message));window.addEventListener('unhandledrejection',e=>window.__watch18cErrors.push(String(e.reason)));</script><script src="/__seenit-watch-next.js"></script></body></html>`);
}
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function evaluate(client, expression) {
  const result = await client.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || 'Erreur 18c');
  return result.result?.value;
}
// Pendant l'attente, une exception (élément pas encore rendu) vaut « pas encore » : seul le délai fait échouer.
const poll = (client, expression) => evaluate(client, expression).catch(() => false);
async function check(client, expression, label) {
  for (let index = 0; index < 60; index++) { if (await poll(client,`Boolean(${expression})`)) return; await delay(50); }
  throw new Error(`#712 ${label}: ${JSON.stringify(await evaluate(client, '({telemetry:window.__watch18c?.telemetry,errors:window.__watch18cErrors,anchor:window.__layoutAnchor,card:window.__layoutAnchor&&document.querySelector("[data-movie-ticket=\\""+window.__layoutAnchor.id+"\\"]")?.getBoundingClientRect().toJSON(),scroll:document.scrollingElement.scrollTop,text:document.body.innerText})'))}`);
}
async function click(client, selector) {
  await evaluate(client, `document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:'center',inline:'center',behavior:'instant'})`);
  await delay(60);
  const point = await evaluate(client, `(()=>{const el=document.querySelector(${JSON.stringify(selector)});const r=el.getBoundingClientRect();return{x:(r.x+r.width/2-visualViewport.offsetLeft)*visualViewport.scale,y:(r.y+r.height/2-visualViewport.offsetTop)*visualViewport.scale}})()`);
  await client.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 });
  await client.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 });
  await delay(40);
}
async function testWatchNextHarness(client, root) {
  const reports = [];
  for (const width of [360, 412, 1280]) {
    await client.send('Emulation.setDeviceMetricsOverride', { width, height: 915, deviceScaleFactor: 1, mobile: width < 640 });
    await client.send('Emulation.setEmulatedMedia', {features:[{name:'prefers-reduced-motion',value:width===412?'reduce':'no-preference'}]});
    await evaluate(client, 'window.__watch18c=undefined');
    await client.send('Page.navigate', { url: 'http://127.0.0.1:4173/__seenit-watch-next.html' });
    // Video regression: keep movie-2 at the same reading point on both layouts.
    await check(client, 'window.__watch18c && document.querySelectorAll("[data-movie-ticket]").length===6', 'films prêts avant la bascule');
    if (width===360) await evaluate(client, `(()=>{const main=document.querySelector('main');main.style.height='915px';main.style.overflowY='auto';const header=document.createElement('header');header.className='home-header';header.style.height='110px';header.textContent='Accueil';main.prepend(header);})()`);
    await evaluate(client, `(()=>{const rail=document.querySelector('#films-a-voir-18c');rail.scrollLeft=312;
      document.querySelector('[aria-label="Films en liste"]').addEventListener('pointerdown',()=>{const card=rail.querySelector('[data-movie-ticket="movie-2"]');window.__layoutAnchor={id:card.dataset.movieTicket,top:card.getBoundingClientRect().top,left:card.getBoundingClientRect().left};},{once:true});})()`);
    if (width===412) fs.writeFileSync(path.join(root,'quality-reports','movie-anchor-rail-412.png'),Buffer.from((await client.send('Page.captureScreenshot',{format:'png'})).data,'base64'));
    await click(client, '[aria-label="Films en liste"]');
    await check(client, `(()=>{const before=window.__layoutAnchor,card=document.querySelector('[data-movie-ticket="'+before.id+'"]');return card?.classList.contains('movie-ticket--horizontal') && Math.abs(card.getBoundingClientRect().top-before.top)<1 && Math.abs(card.getBoundingClientRect().left-before.left)<1;})()`, 'la carte film défilée garde son identité et ses coordonnées à la bascule liste');
    if (width===412) fs.writeFileSync(path.join(root,'quality-reports','movie-anchor-list-412.png'),Buffer.from((await client.send('Page.captureScreenshot',{format:'png'})).data,'base64'));
    await evaluate(client, `document.querySelector('[aria-label="Films en carrousel"]').addEventListener('pointerdown',()=>{const top=document.querySelector('.home-header')?.getBoundingClientRect().bottom||0;const card=[...document.querySelectorAll('[data-movie-ticket]')].find(el=>el.getBoundingClientRect().bottom>top+20);window.__layoutAnchor={id:card.dataset.movieTicket,top:card.getBoundingClientRect().top};},{once:true})`);
    await click(client, '[aria-label="Films en carrousel"]');
    await check(client, `(()=>{const before=window.__layoutAnchor,card=document.querySelector('[data-movie-ticket="'+before.id+'"]');return card && !card.classList.contains('movie-ticket--horizontal') && Math.abs(card.getBoundingClientRect().top-before.top)<1 && Math.abs(card.getBoundingClientRect().left-document.querySelector('#films-a-voir-18c').getBoundingClientRect().left-parseFloat(getComputedStyle(document.querySelector('#films-a-voir-18c')).paddingLeft))<1;})()`, 'la première carte visible en liste reste ancrée au retour carrousel, même au-delà des six premières');
    await evaluate(client, 'window.dispatchEvent(new Event("watchlist-reset-all"))');
    await check(client, 'document.querySelectorAll("[data-movie-ticket]").length===6 && document.querySelector("[data-movie-ticket]").dataset.movieTicket==="movie-0" && document.querySelector("#films-a-voir-18c").scrollLeft===0', 'seul le reset explicite revient au premier film');
    await evaluate(client, 'window.__watch18c=undefined');
    await client.send('Page.navigate', { url: 'http://127.0.0.1:4173/__seenit-watch-next.html' });
    await check(client, 'window.__watch18c && document.querySelectorAll("#home-series-0 article").length===6 && document.querySelectorAll("[data-movie-ticket]").length===6', 'rails de six billets films');
    await check(client, 'document.querySelectorAll(".home-series-section").length===3 && !document.querySelector(".coming-back") && document.documentElement.scrollWidth<=innerWidth', 'trois sections distinctes sans débordement, « Ça revient » masqué quand il est vide');
    // SEENIT-UX-024 : « Ça revient » entre Continuer à regarder et Nouveautés, carte de la maquette.
    await evaluate(client, 'window.__watch18c.addComingBack()');
    await check(client, 'document.querySelectorAll(".home-series-section").length===4 && document.documentElement.scrollWidth<=innerWidth', 'quatre sections sans débordement avec « Ça revient »');
    await check(client, '[...document.querySelectorAll(".home-watch .home-section-name")].map(el=>el.textContent).slice(0,3).join("|")==="Continuer à regarder|Ça revient|Nouveautés"', 'Ça revient juste sous Continuer à regarder');
    await check(client, '(()=>{const card=document.querySelector(".coming-back [data-coming-back=return]");const r=card?.getBoundingClientRect();return card && Math.round(r.width)===262 && Math.round(r.height)===236 && card.querySelector(".coming-back__chip").textContent==="Retour · saison 2" && getComputedStyle(card.querySelector(".coming-back__chip")).textTransform==="uppercase" && card.querySelector(".coming-back__when strong").textContent==="J-3" && card.querySelectorAll(".coming-back__week > span").length===7 && card.querySelectorAll(".coming-back__week > span[data-elapsed]").length===4 && card.querySelector(".coming-back__title").textContent==="Lioness" && card.querySelector(".coming-back__reason").textContent==="Saison 1 vue en entier" && card.querySelector(".coming-back__reason [data-brand-ring]")})()', 'carte Retour : étiquette, J-3 et sa semaine, titre, raison et anneau Vu');
    await check(client, '(()=>{const bell=document.querySelector(".coming-back [data-episode-reminder=S02E01]");const r=bell?.getBoundingClientRect();return bell && bell.getAttribute("aria-label").includes("Lioness, S02E01") && r.width>=44 && r.height>=44 && document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.closest("[data-episode-reminder]")===bell})()', 'la cloche de l’épisode reste touchable au-dessus de la carte');
    await evaluate(client, 'window.__comingBackBell=document.querySelector(".coming-back [data-episode-reminder=S02E01]").getAttribute("aria-pressed");window.__comingBackWrites=window.__watch18c.telemetry.writes.length');
    await click(client, '.coming-back [data-episode-reminder=S02E01]');
    await check(client, 'document.querySelector(".coming-back [data-episode-reminder=S02E01]").getAttribute("aria-pressed")!==window.__comingBackBell && window.__watch18c.telemetry.writes.slice(window.__comingBackWrites).some(write=>write.path.includes("reminders")) && !window.__watch18c.telemetry.opens.includes("tv:coming-back")', 'la cloche bascule le rappel de l’épisode sans ouvrir la fiche');
    // Les contrôles Vu qui suivent comptent les écritures depuis le chargement : celle du rappel en sort.
    await evaluate(client, 'window.__watch18c.telemetry.writes.splice(window.__comingBackWrites)');
    await click(client, '.coming-back [data-coming-back=return] .coming-back__open');
    await check(client, 'window.__watch18c.telemetry.opens.includes("tv:coming-back")', 'la carte ouvre la fiche série');
    await click(client, '.coming-back__all');
    await check(client, 'window.__watch18c.telemetry.opens.includes("upcoming")', '« Tout À venir » ouvre l’onglet À venir');
    if (width===412) fs.writeFileSync(path.join(root,'quality-reports','coming-back-412.png'),Buffer.from((await client.send('Page.captureScreenshot',{format:'png'})).data,'base64'));
    await evaluate(client, 'window.__watch18c.removeComingBack();window.__watch18c.telemetry.opens.length=0;window.scrollTo(0,0)');
    await check(client, '!document.querySelector(".coming-back")', 'Ça revient retiré avant la suite des contrôles');
    await click(client, '#home-series-0 .home-load-more--tile');
    await check(client, 'document.querySelectorAll("#home-series-0 article").length===8', 'la tuile donne accès aux huit séries réelles');
    await click(client, '[aria-label="Continuer à regarder en liste"]');
    await check(client, 'document.querySelector("#home-series-0.home-series-list")', 'l’icône liste ouvre la liste');
    const seriesCheck = '#home-series-0 .series-8f__check';
    await evaluate(client, 'window.__watch18c.telemetry.holdNext=true');
    await click(client, seriesCheck);
    await delay(4300);
    await check(client, 'window.__watch18c.telemetry.writes.length===1 && !document.querySelector(".series-8f__ghost") && !document.querySelector("[data-error=true]")', 'Firestore lent : aucun rollback, faux échec ou succès prématuré');
    await evaluate(client, 'window.__watch18c.releaseWrite()');
    await check(client, 'document.querySelector("#home-series-0 .series-8f__code").textContent.includes("E03") && window.__watch18c.toasts().some(toast=>toast.type==="success")', 'succès annoncé seulement après confirmation Firestore');
    await check(client, '!document.querySelector("#home-series-0 .series-8f__check").disabled', 'séquence Vu terminée avant la nouvelle action');
    await evaluate(client, 'window.__watch18c.telemetry.failNext=true;window.__watch18c.clearToasts()');
    await click(client, seriesCheck);
    await check(client, 'document.querySelector("#home-series-0 [data-error=true]") && window.__watch18c.snapshot()[0].seenEpisodes.length===2', 'échec restauré et réessayable');
    await click(client, seriesCheck);
    await check(client, 'document.querySelector("#home-series-0 .series-8f__check--watched") && !document.querySelector("#home-series-0 .series-8f__check").disabled', 'état à jour conservé');
    await click(client, seriesCheck);
    await check(client, 'window.__watch18c.snapshot()[0].seenEpisodes.length===2', 'retour Non vu du dernier épisode');
    await evaluate(client, 'window.__watch18c.clearToasts()');
    const movie = '[data-movie-ticket="movie-1"]';
    await click(client, `${movie} .movie-ticket__check`);
    await check(client, `document.querySelector('${movie}.movie-ticket--watched') && document.querySelector('${movie} .movie-ticket__check[aria-pressed=true]')`, 'billet déchiré et tampon réversible');
    await click(client, `${movie} .movie-ticket__check`);
    await check(client, `!document.querySelector('${movie}.movie-ticket--watched') && document.querySelector('${movie}.movie-ticket--back')`, 'tap tampon Vu recolle le billet');
    await click(client, '#films-a-voir-18c .home-load-more--tile');
    await check(client, 'document.querySelectorAll("[data-movie-ticket]").length===12', 'la tuile du rail ouvre les douze premiers films en liste');
    await click(client, '[aria-label="Films en liste"]');
    await check(client, 'document.querySelector(".home-movie-list") && document.querySelectorAll("[data-movie-ticket]").length>=3', 'la liste de billets conserve les films chargés');
    while(await evaluate(client, 'Boolean(document.querySelector("#films-a-voir-18c + .home-load-more"))')) await click(client, '#films-a-voir-18c + .home-load-more');
    await check(client, 'document.querySelectorAll("[data-movie-ticket]").length===22', 'la pagination donne accès aux22films');
    await check(client, 'document.querySelector("[data-movie-ticket=movie-0] .movie-ticket__info h3").textContent==="The Punisher : One Last Kill" && document.querySelector("[data-movie-ticket=movie-0] .movie-ticket__info h3").getBoundingClientRect().height<37', 'Punisher deux lignes de18px sans rognage');
    await check(client, 'Array.from(document.querySelectorAll(".movie-ticket__info")).every(info=>{const r=info.getBoundingClientRect(),b=info.closest(".movie-ticket__body").getBoundingClientRect();return r.top>=b.top && r.bottom<=b.bottom})', 'titre acteur et année tiennent dans120px');
    await check(client, 'window.__watch18c.telemetry.actorRequests===0', 'aucune requête acteur pour les billets');
    await evaluate(client, 'window.__actorOpenBefore=window.__watch18c.telemetry.opens.length;window.__movieOrderBefore=[...document.querySelectorAll("[data-movie-ticket]")].map(el=>el.dataset.movieTicket).join(",")');
    await evaluate(client, 'localStorage.removeItem("seenit_user:fixture-a:home_actor_credits_v4_fr_501")');
    await click(client, '[data-movie-ticket="movie-0"] .movie-actor-line');
    await check(client, 'document.querySelector(".actor-profile") && document.querySelector(".actor-profile h2").textContent==="Sean Astin" && window.__watch18c.telemetry.opens.length===window.__actorOpenBefore', 'acteur ouvre sa fiche complète sans ouvrir le film');
    await check(client, 'window.__watch18c.telemetry.actorRequests===1 && document.querySelector(".actor-profile__stat")?.textContent==="8 vus sur 32" && !document.querySelector(".actor-profile__ring,.actor-profile__todo,.actor-profile__seen")', 'filmographie à la demande, vrais titres vus résumés sous le nom (#958 v2)');
    await check(client, 'document.querySelector(".actor-profile__header").getBoundingClientRect().height===290 && document.querySelector(".actor-profile__portrait").getBoundingClientRect().width===96 && document.querySelectorAll(".actor-profile__upcoming .actor-upcoming").length===2 && document.querySelectorAll(".actor-timeline .actor-profile__card").length===12 && document.querySelector(".actor-timeline__year.is-future + .actor-timeline__now + .actor-timeline__year > h4")?.textContent.startsWith("2020") && !document.querySelector(".actor-profile__content > section > h3")?.textContent.includes("Bientôt") && document.querySelectorAll(".actor-profile__tabs > button").length>=3', 'fiche V4 complète : bandeau, portrait, à venir en tête de frise, frise par année (#958) et filtres conditionnels');
    await check(client, 'getComputedStyle(document.querySelector(".actor-profile__tabs > button[aria-pressed=true]")).backgroundColor==="rgb(229, 169, 61)"', 'filtres de filmographie au style des filtres de l’accueil (retour v1.4.295)');
    await check(client, 'Number(getComputedStyle(document.querySelector(".actor-profile-overlay")).zIndex)<160', 'barre de navigation au-dessus de la fiche acteur (retour v1.4.295)');
    await check(client, '(()=>{const unique=root=>{const keys=[...root.querySelectorAll("[data-actor-credit]")].map(el=>el.dataset.actorCredit);return keys.length===new Set(keys).size};const sections=[...document.querySelectorAll(".actor-profile__content > section")].filter(section=>!section.matches(".actor-profile__filmography,.actor-profile__notable"));const above=document.createElement("div");sections.forEach(section=>above.append(section.cloneNode(true)));return unique(above)&&[...document.querySelectorAll(".actor-profile__filmography,.actor-profile__notable")].every(unique)})() && !document.querySelector(".actor-profile__chips") && [...document.querySelectorAll(".actor-timeline small")].some(el=>el.textContent.includes("· voix"))', 'sections disjointes, rôles normalisés et compteurs concentrés dans Ton lien');
    await evaluate(client,'window.__watch18c.telemetry.holdAddNext=true');
    await click(client, '[data-actor-credit="movie:998"] .actor-upcoming__reminder');
    await check(client,`window.__watch18c.snapshot().some(show=>show.tmdbId===998) && document.querySelector('[data-actor-credit="movie:998"] .actor-upcoming__reminder').disabled`,'ajout optimiste : la cloche reste en attente après attribution de son identifiant');
    await evaluate(client,'window.__watch18c.releaseAddWrite()');

    await check(client, 'window.__watch18c.snapshot().some(show=>show.tmdbId===998 && show.notificationsEnabled) && window.__watch18c.telemetry.writes.some(write=>write.path.includes("reminders") && write.path[1]==="fixture-a")', 'rappel acteur réutilise le vrai suivi et le rappel UID de À venir');
    await check(client,`document.querySelector('[data-actor-credit="movie:998"] .actor-upcoming__reminder').getAttribute("aria-pressed")==="true" && !document.querySelector('[data-actor-credit="movie:998"] .actor-upcoming__reminder').disabled`,'la cloche du projet ajouté reflète le rappel confirmé sans réouverture');
    await click(client,'[data-actor-credit="movie:998"] .actor-upcoming__reminder');
    await check(client,`document.querySelector('[data-actor-credit="movie:998"] .actor-upcoming__reminder').getAttribute("aria-pressed")==="false" && window.__watch18c.telemetry.writes.some(write=>write.path.includes("reminders") && write.payload.deleted) && window.__watch18c.snapshot().find(show=>show.tmdbId===998).notificationsEnabled===false`,'second appui : suppression du rappel et état désactivé');
    await check(client, 'document.querySelector(".actor-profile__bio button")', 'Lire la suite seulement pour une bio qui déborde');
    await check(client, '(()=>{const more=document.querySelector(".actor-profile__filmography [data-load-more]")?.textContent||"";return more.includes("Afficher 12 de plus")&&more.includes("18 en attente")})()', 'filmographie : le seul « Afficher plus » de l’app, par lots de douze (#873, #958)');
    await click(client, '.actor-profile__filmography [data-load-more]');
    await check(client, 'document.querySelectorAll(".actor-timeline .actor-profile__card").length>12', 'frise douze puis douze');
    // #1102 : clic réel du footer sur la fiche acteur, pas seulement un callback isolé.
    await check(client, 'document.querySelector(\'[data-actor-credit="movie:281957"] button[aria-label="Ajouter The Revenant"]\')', 'The Revenant dans Sa filmographie : bouton Ajouter présent');
    await evaluate(client, 'window.__watch18c.telemetry.holdAddNext=true');
    await evaluate(client, '(()=>{const button=document.querySelector(\'[data-actor-credit="movie:281957"] button[aria-label="Ajouter The Revenant"]\');button.click();button.click()})()');
    await check(client, 'window.__watch18c.snapshot().filter(show=>show.tmdbId===281957 && show.mediaType==="movie").length===1', 'double clic Ajouter : une seule fiche exacte The Revenant suivie');
    await evaluate(client, 'window.__watch18c.releaseAddWrite()');
    await check(client, '!document.querySelector(\'[data-actor-credit="movie:281957"] button[aria-label="Ajouter The Revenant"]\')', 'The Revenant suivi : sa carte de frise quitte « Ajouter » dans la même fiche');
    // #1102 revue P1 : l'état « À jour » annule une remise à zéro de série via le vrai toast.
    await evaluate(client, 'window.__watch18c.completeActorSeries()');
    await check(client, 'document.querySelector(\'[data-actor-credit="tv:10"] button[aria-label^="À jour"]\')', 'une série à jour expose son action');
    await click(client, '[data-actor-credit="tv:10"] button[aria-label^="À jour"]');
    await check(client, 'window.__watch18c.snapshot().find(show=>show.tmdbId===10)?.seenEpisodes.length===0 && window.__watch18c.toasts().some(toast=>toast.message==="Série remise dans « À voir »" && typeof toast.onUndo==="function")', 'remise à zéro : un bouton Annuler conserve la possibilité de récupérer la progression');
    await evaluate(client, 'window.__watch18c.toasts().find(toast=>toast.message==="Série remise dans « À voir »").onUndo()');
    await check(client, 'window.__watch18c.snapshot().find(show=>show.tmdbId===10)?.seenEpisodes.length===3 && window.__watch18c.snapshot().find(show=>show.tmdbId===10)?.status==="completed"', 'Annuler restaure exactement les trois épisodes et le statut');
    await click(client, '.actor-profile__heart');
    await check(client, 'document.querySelector(".actor-profile__heart").getAttribute("aria-pressed")==="true"', 'favori écrit dans le vrai store partagé');
    await click(client, '[data-actor-credit="movie:1000"] button[aria-label="Ajouter Filmographie 0"]');
    await check(client, 'window.__watch18c.snapshot().some(show=>show.tmdbId===1000 && show.status==="plan_to_watch")', 'ajout À voir par le handler de production');
    await client.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
    await client.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
    await check(client, '!document.querySelector(".actor-profile") && document.activeElement.getAttribute("aria-label")==="Acteur : Sean Astin"', 'Échap ferme et restaure le focus acteur');
    await click(client, '[data-movie-ticket="movie-0"] .movie-actor-line');
    await check(client, 'document.querySelector(".actor-profile") && window.__watch18c.telemetry.actorRequests===1', 'réouverture en cache sans seconde requête');
    await evaluate(client, 'document.querySelector(".actor-profile").scrollTop=0');
    await client.send('Page.captureScreenshot',{format:'png'}).then(result=>fs.writeFileSync(path.join(root,'quality-reports',`movie-actor-${width}.png`),Buffer.from(result.data,'base64')));
    await evaluate(client, 'history.back()');
    await check(client, '!document.querySelector(".actor-profile")', 'Retour système ferme la fiche complète');
    await client.send('Emulation.setEmulatedMedia', { media: '', features: [{ name:'prefers-reduced-motion',value:'reduce' }] });
    await click(client, `${movie} .movie-ticket__check`);
    await check(client, `document.querySelector('${movie}.movie-ticket--watched') && parseFloat(getComputedStyle(document.querySelector('${movie} .movie-ticket__stub')).animationDuration)<=.01`, 'animations réduites et même résultat métier');
    await check(client, 'window.__watch18cErrors.length===0', 'aucune erreur runtime');
    fs.writeFileSync(path.join(root,'quality-reports',`watch-next-18c-${width}.png`),Buffer.from((await client.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:true})).data,'base64'));
    await evaluate(client, 'window.__watch18c.switchAccount()');
    await check(client, 'document.querySelector("[data-movie-ticket=movie-0] .movie-actor-line").getAttribute("aria-label")==="Acteur : Premier Rôle" && !document.querySelector("[data-movie-ticket=movie-0] .movie-actor-line small") && localStorage.getItem("seenit_user:fixture-b:home_actor_index")==="{}"', 'le compte suivant ne reçoit pas les titres vus ni les raisons du précédent');
    reports.push({width,status:'pass',realActions:['markEpisodeWatched','markMovieWatched','markWatchRecordUnseen'],reducedMotion:true});
  }
  return reports;
}
module.exports = { buildWatchNextHarness, testWatchNextHarness };
