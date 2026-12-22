/**
 * Identifiant stable d'une actualité : la même série et le même événement donnent le même document, quel que soit
 * l'appareil (PWA et APK) qui le détecte. L'état « lu » (`readNewsIds`) suit donc l'événement, sans doublon.
 */
export function newsEventId(type: string, showId: string, key = ''): string {
  const raw = [type, showId, key].filter(Boolean).join('_');
  return raw.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 140);
}
