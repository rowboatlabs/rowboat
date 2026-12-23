import { describe, expect, it } from 'vitest';

import { fileCountLabel, folderCrumbs, folderFromLink, folderListing, popsToFolder } from './files-browse';

const entries = [
  { path: 'readme.md' },
  { path: 'qa/plan.md' },
  { path: 'qa/code-block-copy/one.md' },
  { path: 'qa/code-block-copy/two.md' },
  { path: 'qa/Notes.md' },
  { path: 'qa/old.md', state: 'deleted' as const },
  { path: 'Design/logo.png' },
  { path: 'qa2/x.md' },
];

describe('folderListing', () => {
  it('lists the root: subfolders by name with their file counts, then root files', () => {
    const { folders, files } = folderListing(entries, '');
    expect(folders).toEqual([
      { path: 'Design', name: 'Design', fileCount: 1 },
      { path: 'qa', name: 'qa', fileCount: 4 },
      { path: 'qa2', name: 'qa2', fileCount: 1 },
    ]);
    expect(files.map((f) => f.path)).toEqual(['readme.md']);
  });

  it('scopes to one folder, not its look-alike sibling, and leaves Trash out', () => {
    const { folders, files } = folderListing(entries, 'qa');
    expect(folders).toEqual([{ path: 'qa/code-block-copy', name: 'code-block-copy', fileCount: 2 }]);
    expect(files.map((f) => f.path)).toEqual(['qa/Notes.md', 'qa/plan.md']);
  });

  it('is empty for a folder with nothing left in it', () => {
    expect(folderListing(entries, 'gone')).toEqual({ folders: [], files: [] });
  });
});

describe('folderCrumbs', () => {
  it('is just Files at the root', () => {
    expect(folderCrumbs('')).toEqual([{ label: 'Files', folder: '' }]);
  });
  it('climbs back up one part at a time', () => {
    expect(folderCrumbs('qa/code-block-copy')).toEqual([
      { label: 'Files', folder: '' },
      { label: 'qa', folder: 'qa' },
      { label: 'code-block-copy', folder: 'qa/code-block-copy' },
    ]);
  });
});

describe('popsToFolder', () => {
  const routes = [
    { name: 'chat', params: { space: 'S1' } },
    { name: 'files', params: { space: 'S1' } },
    { name: 'files', params: { space: 'S1', folder: 'qa' } },
    { name: 'files', params: { space: 'S1', folder: 'qa/code-block-copy' } },
    { name: 'file', params: { space: 'S1', assetId: 'a1' } },
  ];
  it('counts the screens back to the folder you came down through', () => {
    expect(popsToFolder(routes, 4, 'S1', 'qa')).toBe(2);
    expect(popsToFolder(routes, 4, 'S1', '')).toBe(3);
    expect(popsToFolder(routes, 3, 'S1', 'qa/code-block-copy')).toBe(0);
  });
  it('is null when no screen shows it (a link landed deeper), or it is another space', () => {
    expect(popsToFolder(routes.slice(3), 1, 'S1', 'qa')).toBeNull();
    expect(popsToFolder(routes, 4, 'S2', 'qa')).toBeNull();
  });
});

describe('folderFromLink', () => {
  it('joins one segment per level, decoded, as the web route writes it', () => {
    expect(folderFromLink(['qa', 'code%20block'])).toBe('qa/code block');
    expect(folderFromLink([])).toBe('');
    expect(folderFromLink(['100%'])).toBe('100%');
  });
});

it('fileCountLabel', () => {
  expect(fileCountLabel(1)).toBe('1 file');
  expect(fileCountLabel(3)).toBe('3 files');
});
