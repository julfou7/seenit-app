/**
 * #1172 : les ids d'actualités lues dont l'actualité n'existe plus sont retirés de la liste. Les actualités
 * sont créées avec un id aléatoire et jamais recréées, donc un id orphelin ne sert plus à rien. On ne
 * conclut qu'à partir d'une liste complète lue sur le serveur : un fil plein (limite atteinte) ou issu du
 * cache peut omettre des actualités encore présentes, et rien n'est alors retiré.
 */
export function orphanReadNewsIds(
  readIds: readonly string[],
  presentIds: readonly string[],
  options: { complete: boolean }
): string[] {
  if (!options.complete) return [];
  const present = new Set(presentIds);
  return [...new Set(readIds)].filter(id => !present.has(id));
}
