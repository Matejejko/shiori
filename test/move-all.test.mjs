// Move all: the others' addresses on a new site, worked out from one example (src/lib/move-all.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { titleSlugs, titleIn, likeAddresses } from '../src/lib/move-all.js';

const old = (name, slug, siteId = 'old.example') => ({ siteId, slug, name });

test('a title in an address: as on the site it is on now, without its ids, and as the name says', () => {
  assert.deepEqual(titleSlugs(old('Solo Leveling', '/manga/solo-leveling')), ['solo-leveling']);
  assert.deepEqual(titleSlugs(old("Hell’s Paradise: Jigokuraku", '/read/hell-s-paradise/')), ['hell-s-paradise', 'hells-paradise-jigokuraku']);
  assert.deepEqual(titleSlugs(old('Not Interested', '1j7n-not-interested-in-dating', 'comix')), ['not-interested-in-dating', 'not-interested']);
  assert.deepEqual(titleSlugs(old('Solo Max', 'solo-max-level-newbie-1a2b3c4d', 'asura')), ['solo-max-level-newbie', 'solo-max']);
  assert.deepEqual(titleSlugs(old('Kaiju No. 8', '0086250808-kaiju-no-8', 'thunder')), ['kaiju-no-8']);
  // ids and page names say nothing of a title
  assert.deepEqual(titleSlugs(old('Berserk', '801513ba-a712-498c-8f57-cae55b38cc92', 'mangadex')), ['berserk']);
  assert.deepEqual(titleSlugs(old('Berserk', '01J76XY7E9FNDZ1DBBM6PBJPFK', 'weebcentral')), ['berserk']);
  assert.deepEqual(titleSlugs(old('Tower of God', '/en/fantasy/tower-of-god/list')), ['tower-of-god']);
  assert.deepEqual(titleSlugs(old('École & Café', 'https://x.example/m/%C3%A9cole-caf%C3%A9')), ['école-café', 'ecole-cafe']);
  assert.deepEqual(titleSlugs(old('나 혼자만 레벨업', '/m/1')), ['나-혼자만-레벨업']);
  assert.deepEqual(titleSlugs({ siteId: 'old.example', name: '!!', slug: '/m/7' }), []);
});

test('the example says where the title stands, and the others are built the same way', () => {
  const solo = old('Solo Leveling', '/manga/solo-leveling'), berserk = old('Berserk', '/manga/berserk');
  const like = (url, e, other) => { const w = titleIn(url, e); return w && !w.id ? likeAddresses(url, w, other) : w; };
  assert.deepEqual(like('https://new.example/manga/solo-leveling/', solo, berserk), ['https://new.example/manga/berserk/']);
  assert.deepEqual(like('https://new.example/read-solo-leveling-manhwa', solo, berserk), ['https://new.example/read-berserk-manhwa']);
  assert.deepEqual(like('https://new.example/m/Solo-Leveling/overview', solo, berserk), ['https://new.example/m/berserk/overview']);
  assert.deepEqual(like('https://new.example/manga/berserk/', berserk, old('Hell’s Paradise', '/manga/hell-s-paradise')), ['https://new.example/manga/hell-s-paradise/', 'https://new.example/manga/hells-paradise/']);
  assert.deepEqual(like('https://new.example/m/berserk', berserk, old('마법 소녀', '/m/9')), [`https://new.example/m/${encodeURIComponent('마법-소녀')}`]);
  assert.deepEqual(like('https://new.example/manga/solo_leveling/', solo, old('Tower of God', '/manga/tower-of-god')), ['https://new.example/manga/tower_of_god/']);
  assert.deepEqual(like('https://new.example/novel/Solo-Leveling.html', solo, berserk), ['https://new.example/novel/berserk.html']);
  assert.deepEqual(like('https://new.example/m/berserk', berserk, old('Odd One', '/manga/odd-one-\ud800')), ['https://new.example/m/odd-one-%EF%BF%BD', 'https://new.example/m/odd-one']);
  // an id beside the title, or in a part of its own, is each series' own; whole words only; no title at all
  assert.deepEqual(like('https://new.example/manga/723/solo-leveling', solo, berserk), { id: true });
  assert.deepEqual(like('https://comix.to/title/1j7n-solo-leveling', solo, berserk), { id: true });
  assert.deepEqual(like('https://new.example/manga/solo-leveling-7de80a82', solo, berserk), { id: true });
  assert.equal(like('https://new.example/manga/berserker/', berserk, solo), null);
  assert.equal(like('https://new.example/title/801513ba-a712', solo, berserk), null);
  // a name can't leave its place in the path, whatever it holds
  assert.deepEqual(like('https://new.example/m/berserk', berserk, old('../../evil?x=#y', '/m/..%2F..%2Fadmin-page')), ['https://new.example/m/..%2F..%2Fadmin-page', 'https://new.example/m/evil-x-y']);
});
