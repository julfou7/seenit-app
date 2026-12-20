/**
 * Corps d'un document `users/{uid}/shows/{id}` (#1174, AUD-FS-12).
 * L'identifiant est la clé du document : chaque lecture le dérive de `doc.id`
 * (`{ ...doc.data(), id: doc.id }`). Le recopier dans le corps créait un
 * doublon qui pouvait diverger ; aucune écriture complète ne le stocke plus.
 */
export function showDocumentData<T extends { id?: unknown }>(show: T): Omit<T, 'id'> {
  const { id: _documentKey, ...data } = show;
  return data;
}
