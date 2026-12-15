// Protège le serveur local des autres sites ouverts dans le navigateur.
// Une page web quelconque peut envoyer des requêtes à 127.0.0.1 (sans lire la réponse, mais assez pour
// lancer une proposition de Claude ou vider la liste des exports) et, par « DNS rebinding », se faire
// passer pour un hôte local afin de lire les réponses (liste des dossiers du disque, trace GPS…).
// On n'accepte donc que les requêtes adressées à un nom local et venant de l'interface elle-même
// (même site) ou d'un outil sans navigateur (script, curl), qui n'envoie ni Origin ni Sec-Fetch-Site.

const LOCAL_NAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Nom d'hôte sans le port : « localhost:5173 » → « localhost », « [::1]:4300 » → « [::1] ». */
function hostName(host: string): string {
  const name = host.startsWith('[') ? host.slice(0, host.indexOf(']') + 1) : host.split(':')[0]!;
  return name.toLowerCase();
}

export interface RequestOrigin {
  host?: string;
  origin?: string;
  secFetchSite?: string | string[];
}

/** Raison du refus, ou undefined si la requête peut passer. */
export function rejectReason({ host, origin, secFetchSite }: RequestOrigin): string | undefined {
  if (!host || !LOCAL_NAMES.has(hostName(host))) return `hôte non local (${host ?? 'absent'})`;
  if (origin !== undefined) {
    let name: string;
    try {
      name = new URL(origin).hostname.toLowerCase();
    } catch {
      return `origine illisible (${origin})`;
    }
    if (!LOCAL_NAMES.has(name)) return `origine non locale (${origin})`;
  }
  if (secFetchSite === 'cross-site') return 'requête venant d’un autre site';
  return undefined;
}
