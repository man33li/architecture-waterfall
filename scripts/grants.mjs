const kinds = ['read','write','create'];
const covers = (scope,file) => scope === file || (scope.endsWith('/') && file.startsWith(scope));
export const grantChoice = 'Agree and save project builder access';
export const grantGuidance = 'For an implementation brief use intent:deliver and propose minimal builders {read,write,create} paths (directory prefixes end in /). Only the developer can save these additional private-copy permissions. Never include commands or protected evidence. For planning only use intent:plan. Reuse standing grants on small tasks too; if unavailable continue authorized work inline.';

export function reviewOffer(view,prepare) {
  if (!view.planning?.builders) return;
  try { return prepare(view.planning.builders); }
  catch { return {notice:'Builder scope unavailable. No access change; continue authorized work inline.'}; }
}

export function checkSource(file,kind) {
  const parts=file.replace(/\/$/,'').split('/');
  if (parts.some(p=>/^(?:agents\.md|claude\.md|auth\.json|models\.json)$|(?:^|[-_.])(?:secrets?|credentials?|tokens?|private[-_]?keys?|id_rsa|id_ed25519)(?:$|[-_.])|\.(?:pem|key|pfx|p12|kdbx|env)$/i.test(p)))
    throw Error('Exclude credentials and project instructions');
  if (kind!=='read' && (parts[0]==='tasks' || parts.some(p=>/^law(?:-[a-z0-9-]+)?\.json$/i.test(p))))
    throw Error('Exclude protected acceptance evidence');
}

export function additionalScope(before,requested,writeIncludesRead=false) {
  const added={}, merged={};
  for (const kind of kinds) {
    const current=before?.[kind] ?? [];
    const paths=requested[kind] ?? [];
    if (!Array.isArray(paths) || paths.length>12) throw Error('Use up to 12 source scopes per operation');
    const covered=writeIncludesRead && kind==='read' ? [...current,...(before?.write ?? []),...requested.write] : current;
    added[kind]=[...new Set(paths)].filter(file=>!covered.some(p=>covers(p,file)));
    for (const file of added[kind]) checkSource(file,kind);
    merged[kind]=[...current,...added[kind]];
  }
  if (!kinds.some(k=>added[k].length)) return;
  if (!merged.write.length && !merged.create.length) throw Error('Name a source path to write or create');
  return {added,merged};
}

export function offer(root,added,save) {
  const lines=[`Project: ${root}`, 'Additional access for this and future sessions until revoked:',
    ...kinds.map(kind=>`${kind}: ${JSON.stringify(added[kind])}`),
    'Write includes reading those targets. A trailing / covers future files.',
    'Private proposals only. Existing permissions remain. No new commands, direct checkout writes or deployment.'];
  return {lines,save};
}

// A failed optional save must not undo product agreement or report a grant.
export function finishOffer(option,selected) {
  if (!option) return;
  if (!option.save) return option.notice;
  if (!selected) return 'Builder access unchanged.';
  try {
    option.save();
    return 'Project builder access saved. Use scoped private proposals.';
  } catch {
    return 'Builder access not saved. Check current permissions; continue authorized work inline.';
  }
}
