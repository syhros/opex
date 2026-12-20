import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { matchSidecar, parseMediaPath, parseName, splitShowFolder, type ParsedEpisode, type ParsedMovie } from '../src/library/parser';

const movie = (p: string) => {
  const r = parseMediaPath(p, 'movies');
  expect(r.kind, p).toBe('movie');
  return r as ParsedMovie;
};
const episode = (p: string) => {
  const r = parseMediaPath(p, 'shows');
  expect(r.kind, p).toBe('episode');
  return r as ParsedEpisode;
};

describe('movie paths', () => {
  it('parses Plex style', () => {
    const r = movie('Film Name (2010)/Film Name (2010).mkv');
    expect(r).toMatchObject({ title: 'Film Name', year: 2010, folderKey: 'movie:film name:2010' });
  });
  it('prefers a dated folder over a scene filename', () => {
    const r = movie('Night Market (2019)/Night.Market.2019.1080p.WEB-DL.DDP5.1.H.264-GRP.mkv');
    expect(r).toMatchObject({ title: 'Night Market', year: 2019 });
    expect(movie('Avengers Invinity War (2018)/Avengers.Infinity.War.2018.UHD.BluRay.mkv').title).toBe('Avengers Invinity War');
  });
  it('parses bare scene names', () => {
    expect(movie('Night.Market.2019.1080p.WEB-DL.DDP5.1.H.264-GRP.mkv')).toMatchObject({ title: 'Night Market', year: 2019 });
    expect(movie('Blade.Runner.2049.2017.2160p.UHD.BluRay.mkv')).toMatchObject({ title: 'Blade Runner 2049', year: 2017 });
    expect(movie('2001.A.Space.Odyssey.1968.1080p.mkv')).toMatchObject({ title: '2001 A Space Odyssey', year: 1968 });
    expect(movie('1917.2019.2160p.mkv')).toMatchObject({ title: '1917', year: 2019 });
    expect(movie('Kingdom.Of.The.Planet.Of.The.Apes.2024.2160p.4K.WEB.x265.10bit.AAC5.1-[YTS.MX].mkv')).toMatchObject({
      title: 'Kingdom Of The Planet Of The Apes',
      year: 2024,
    });
    expect(movie('Guardians.of.the.Galaxy.Vol.2.2017.IMAX.2160p.mkv')).toMatchObject({ title: 'Guardians of the Galaxy Vol 2', year: 2017 });
  });
  it('falls back to the folder title without a year, then the file', () => {
    expect(movie('Brothers/Brothers.mp4')).toMatchObject({ title: 'Brothers', year: null });
    expect(movie('Brothers.mp4')).toMatchObject({ title: 'Brothers', year: null });
  });
  it('reads id hints from folders and files', () => {
    expect(movie('Chroma Peak (2021) {tmdb-900002}/Chroma Peak (2021).mkv')).toMatchObject({ title: 'Chroma Peak', year: 2021, tmdbId: 900002 });
    expect(movie('Tidewater (2012) [imdbid-tt0900010]/Tidewater (2012).mp4')).toMatchObject({ imdbId: 'tt0900010', title: 'Tidewater' });
    expect(movie('X (2020) [tmdbid-55]/x.mkv').tmdbId).toBe(55);
    expect(movie('Y (2020) {imdb-tt123}/y.mkv').imdbId).toBe('tt123');
  });
  it('excludes samples, trailers and extras', () => {
    expect(parseMediaPath('Film (2010)/Film-sample.mkv', 'movies').kind).toBe('extra');
    expect(parseMediaPath('Film (2010)/Film.2010.1080p.Sample.mp4', 'movies').kind).toBe('extra');
    expect(parseMediaPath('Film (2010)/Film-trailer.mp4', 'movies').kind).toBe('extra');
    expect(parseMediaPath('Film (2010)/Featurettes/Making of.mkv', 'movies').kind).toBe('extra');
    expect(parseMediaPath('Film (2010)/Extras/x.mkv', 'movies').kind).toBe('extra');
    expect(parseMediaPath('Film (2010)/Behind The Scenes/x.mkv', 'movies').kind).toBe('extra');
    expect(parseMediaPath('Film (2010)/notes.txt', 'movies').kind).toBe('ignored');
    // "Behind" in a title is not an extra.
    expect(movie('Leave The World Behind (2023)/Leave.the.World.Behind.2023.2160p.mkv').title).toBe('Leave The World Behind');
  });
  it('leaves TV episodes to the TV library (one downloads folder for both)', () => {
    for (const p of [
      'Alien.Earth.S01E03.Metamorphosis.2160p.DSNP.WEB-DL.DDP5.1.DV.HDR.H.265-FLUX.mkv',
      '3.Body.Problem.S01.2024.2160p.NF.WEB-DL.DDP5.1.Atmos.DV.HDR.H.265-HHWEB/3.Body.Problem.S01E01.2024.2160p.NF.WEB-DL.DDP5.1.Atmos.DV.HDR.H.265-HHWEB.mkv',
      'Show 1x02 Name.mkv',
      'Some Show/Season 2/01 - Pilot.mkv',
      'S01 Sword Art Online REMUX/Sword Art Online 01.mkv',
    ]) {
      expect(parseMediaPath(p, 'movies'), p).toEqual({ kind: 'ignored', reason: 'TV episode' });
    }
    expect(movie('Se7en.1995.1080p.BluRay.mkv')).toMatchObject({ title: 'Se7en', year: 1995 });
    expect(movie('Blade.Runner.2049.2017.1920x1080.mkv').title).toBe('Blade Runner 2049');
  });
  it('drops an edition from the title', () => {
    expect(movie('Ong Bak 2 Theatrical Cut 2008 1080p Blu-ray Remux VC-1 DTS-HD MA 5.1 - KRaLiMaRKo.mkv')).toMatchObject({ title: 'Ong Bak 2', year: 2008 });
    expect(movie("Blade Runner Final Cut (1982)/Blade Runner Final Cut (1982).mkv").title).toBe('Blade Runner');
    expect(movie('Aliens (1986) {edition-Special Edition}/Aliens (1986) {edition-Special Edition}.mkv')).toMatchObject({ title: 'Aliens', year: 1986 });
    expect(movie('Film.Extended.Unrated.2004.1080p.mkv').title).toBe('Film');
    expect(movie('The.Final.Cut.2004.1080p.mkv').title).toBe('The Final Cut');
  });
  it('handles a home video folder without a year', () => {
    expect(movie('Untitled Home Video/clip01.mp4')).toMatchObject({ title: 'Untitled Home Video', year: null });
  });
});

describe('episode paths', () => {
  it('parses Plex style', () => {
    const r = episode('Show (2019)/Season 01/Show - S01E01 - Title.mkv');
    expect(r).toMatchObject({ showTitle: 'Show', showYear: 2019, season: 1, episode: 1, episodeEnd: null, episodeTitle: 'Title' });
    expect(r.folderKey).toBe('show:show:2019');
  });
  it('parses multi-episode files', () => {
    expect(episode('Signal Lost (2019)/Season 01/Signal Lost - S01E03-E04 - Two Nights.mkv')).toMatchObject({
      season: 1,
      episode: 3,
      episodeEnd: 4,
      episodeTitle: 'Two Nights',
    });
    expect(episode('S/Season 1/S - S01E01E02.mkv')).toMatchObject({ episode: 1, episodeEnd: 2 });
    expect(episode('S/Season 1/S.S01E05-06.720p.mkv')).toMatchObject({ episode: 5, episodeEnd: 6 });
    expect(episode('S/Season 1/S.S01E05-1080p.mkv')).toMatchObject({ episode: 5, episodeEnd: null });
  });
  it('parses specials', () => {
    expect(episode('Signal Lost (2019)/Season 00/Signal Lost - S00E01 - Behind the Scenes.mkv')).toMatchObject({ season: 0, episode: 1 });
    expect(episode('Show/Specials/Show - E02.mkv')).toMatchObject({ season: 0, episode: 2 });
  });
  it('parses 1x02 and bare episode numbers', () => {
    expect(episode('Show/Season 1/Show 1x02 Name.mkv')).toMatchObject({ season: 1, episode: 2, episodeTitle: 'Name' });
    expect(episode('Show/Season 3/03 - The Third.mkv')).toMatchObject({ season: 3, episode: 3 });
    expect(episode('THD - Long Night (2011)/Season 01/The Hollow Dead Webisodes Long Night E01.mp4')).toMatchObject({ season: 1, episode: 1 });
  });
  it('parses scene names and odd layouts', () => {
    expect(episode('Harbour Lights/Season 1/Harbour Lights S01E02.mp4')).toMatchObject({ showTitle: 'Harbour Lights', season: 1, episode: 2 });
    expect(episode('The.Kiln.S01E04.Ashes.2160p.DSNP.WEB-DL.DDP5.1.H.265-GRP.mkv')).toMatchObject({
      showTitle: 'The Kiln',
      season: 1,
      episode: 4,
      episodeTitle: 'Ashes',
    });
    expect(episode('The Lantern House/The.Lantern.House.2025.S01E02.1080p.HEVC.x265-GRP[site.example].mkv')).toMatchObject({
      showTitle: 'The Lantern House',
      season: 1,
      episode: 2,
    });
    expect(
      episode('Copper Coast/Season 02/Copper Coast (2008) S02E05 (1080p DS4K AMZN WEB-DL x265 SDR DDP 5.1 English - Uploader GRP).mkv'),
    ).toMatchObject({ showTitle: 'Copper Coast', season: 2, episode: 5, episodeTitle: null });
    expect(episode('Crown of Ash/Crown.of.Ash.S05-2160p.BluRay/Crown.of.Ash.S05E09.The.Long.Winter-2160p.mkv')).toMatchObject({
      showTitle: 'Crown of Ash',
      season: 5,
      episode: 9,
    });
    expect(episode('Show {tmdb-910001}/Season 1/x S01E01.mkv').tmdbId).toBe(910001);
  });
  it('treats season and release folders at the root as the show, not a show of their own', () => {
    const key = episode('Harbour Lights/Season 1/Harbour Lights S01E02.mp4').folderKey;
    expect(episode('Harbour Lights S02/Harbour.Lights.S02E03.1080p.WEB.h264-GRP.mkv')).toMatchObject({ showTitle: 'Harbour Lights', season: 2, episode: 3, folderKey: key });
    expect(episode('Harbour.Lights.S02E06.2160p.web.h265-grp/harbour.lights.s02e06.2160p.web.h265-grp.mkv')).toMatchObject({ showTitle: 'Harbour Lights', season: 2, episode: 6, folderKey: key });
    expect(episode('Harbour Lights S02E01 Sirens at Sea/Harbour Lights S02E01.mkv')).toMatchObject({ showTitle: 'Harbour Lights', folderKey: key });
    expect(episode('Harbour Lights Season 3/03 - Third.mkv')).toMatchObject({ showTitle: 'Harbour Lights', season: 3, episode: 3, folderKey: key });
    expect(episode('S01 Harbour Lights/05 - Fifth.mkv')).toMatchObject({ showTitle: 'Harbour Lights', season: 1, episode: 5 });
    expect(splitShowFolder('Series 7 The Contenders')).toEqual({ name: 'Series 7 The Contenders', season: null });
  });
  it('excludes creditless openings and endings', () => {
    for (const p of ['S01 Sword Art Online REMUX/NCOP #01.mkv', 'S01 Sword Art Online REMUX/NCED #02.mkv', 'Show/Season 1/Creditless Opening 1.mkv']) {
      expect(parseMediaPath(p, 'shows').kind, p).toBe('extra');
    }
  });
  it('excludes featurettes in show folders', () => {
    expect(parseMediaPath('Mr. Elsewhere/Featurettes/The Locksmith - Cinema trailer.mkv', 'shows').kind).toBe('extra');
  });
});

describe('parseName', () => {
  it('cleans up names', () => {
    expect(parseName('The.Glass.Orbit.Returns (2021)')).toMatchObject({ title: 'The Glass Orbit Returns', year: 2021 });
    expect(parseName('A Man Named Arlo 2022 1080p BluRay DD+5.1 x264-GRP')).toMatchObject({ title: 'A Man Named Arlo', year: 2022 });
    expect(parseName('Mr. Elsewhere')).toMatchObject({ title: 'Mr. Elsewhere', year: null });
  });
});

describe('sidecars', () => {
  const v = '/m/Big Buck Test (2008)/Big Buck Test (2008).mp4';
  const sc = (n: string) => matchSidecar(v, `/m/Big Buck Test (2008)/${n}`);
  it('parses language/forced/sdh tokens', () => {
    expect(sc('Big Buck Test (2008).en.srt')).toMatchObject({ language: 'eng', forced: false, sdh: false, codec: 'subrip' });
    expect(sc('Big Buck Test (2008).en.forced.srt')).toMatchObject({ language: 'eng', forced: true });
    expect(sc('Big Buck Test (2008).en.sdh.srt')).toMatchObject({ language: 'eng', sdh: true });
    expect(sc('Big Buck Test (2008).en.cc.srt')).toMatchObject({ sdh: true });
    expect(sc('Big Buck Test (2008).en.hi.srt')).toMatchObject({ sdh: true });
    expect(sc('Big Buck Test (2008).fr.ass')).toMatchObject({ language: 'fre', codec: 'ass' });
    expect(sc('Big Buck Test (2008).ssa')).toMatchObject({ language: null, codec: 'ssa' });
    expect(sc('Big Buck Test (2008).eng.vtt')).toMatchObject({ language: 'eng', codec: 'webvtt' });
    expect(sc('Big Buck Test (2008).English.srt')).toMatchObject({ language: 'eng' });
    expect(sc('Big Buck Test (2008).pt-BR.srt')).toMatchObject({ language: 'por' });
    expect(sc('Big Buck Test (2008).en.Commentary.srt')).toMatchObject({ language: 'eng', title: 'Commentary' });
  });
  it('rejects unrelated files', () => {
    expect(sc('Other.en.srt')).toBeNull();
    expect(sc('Big Buck Test (2008).en.txt')).toBeNull();
  });
});

describe('library-layout corpus', () => {
  // ~1,500 paths with the shapes found in real libraries (Plex folders, scene names, season packs,
  // bracket tags, featurettes), with every title and group name replaced by invented words.
  it('parses at least 95% of the corpus', () => {
    const file = path.join(__dirname, 'fixtures', 'synthetic-library-paths.txt');
    const lines = fs
      .readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .filter(Boolean);
    expect(lines.length).toBeGreaterThan(100);
    const failures: string[] = [];
    for (const line of lines) {
      const isTv = line.startsWith('TV Programs/');
      const rel = line.replace(/^(Films|TV Programs)\//, '');
      const r = parseMediaPath(rel, isTv ? 'shows' : 'movies');
      let ok: boolean;
      if (r.kind === 'extra') ok = /sample|featurette|trailer|extras/i.test(line);
      else if (isTv) ok = r.kind === 'episode' && !!r.showTitle && r.season >= 0 && r.episode > 0;
      else ok = r.kind === 'movie' && !!r.title && r.year !== null;
      if (!ok) failures.push(`${line} → ${JSON.stringify(r)}`);
    }
    const accuracy = 1 - failures.length / lines.length;
    console.log(`parser corpus: ${lines.length - failures.length}/${lines.length} (${(accuracy * 100).toFixed(1)}%)`);
    if (failures.length) console.log(`failures:\n${failures.join('\n')}`);
    expect(accuracy).toBeGreaterThanOrEqual(0.95);
  });
});

describe('parseNfo', () => {
  it('reads Kodi movie / tvshow / episode files', async () => {
    const { parseNfo } = await import('../src/library/localmeta');
    expect(
      parseNfo(`<?xml version="1.0" encoding="UTF-8"?>
<movie>
  <title>Café &amp; Co</title><originaltitle>Café et Cie</originaltitle>
  <ratings><rating name="imdb" default="true"><value>7.4</value></rating></ratings>
  <plot><![CDATA[Two <b>friends</b> open a café.]]></plot>
  <runtime>97</runtime><premiered>2014-06-02</premiered>
  <genre>Comedy</genre><genre>Drama</genre><studio>Studio A / Studio B</studio>
</movie>`),
    ).toEqual({
      title: 'Café & Co',
      originalTitle: 'Café et Cie',
      releaseDate: '2014-06-02',
      year: 2014,
      overview: 'Two <b>friends</b> open a café.',
      runtimeMin: 97,
      rating: 7.4,
      genres: ['Comedy', 'Drama'],
      studios: ['Studio A', 'Studio B'],
    });
    expect(parseNfo('<tvshow><title>Flight 462</title><year>2015</year><genre>Horror, Drama</genre><network>AMC</network></tvshow>')).toEqual({
      title: 'Flight 462',
      year: 2015,
      genres: ['Horror', 'Drama'],
      studios: ['AMC'],
    });
    // A bare URL (Plex/Radarr "link" nfo) carries no details.
    expect(parseNfo('https://www.themoviedb.org/movie/603')).toEqual({});
  });
});

describe('isSpinOffTitle', () => {
  it('flags "<Show> - <Subtitle>" folders against the parent show only', async () => {
    const { isSpinOffTitle } = await import('../src/metadata/matcher');
    expect(isSpinOffTitle('Fear the Hollow Dead - Flight 77', 'Fear the Hollow Dead')).toBe(true);
    expect(isSpinOffTitle('The Hollow Dead: Long Night', 'The Hollow Dead')).toBe(true);
    // The spin-off's own TMDB entry, and other spellings of the same title, are fine.
    expect(isSpinOffTitle('Fear the Hollow Dead - Crossing', 'Fear the Hollow Dead: Crossing')).toBe(false);
    expect(isSpinOffTitle('The Hollow Dead - The Ferryman Tapes', 'The Ferryman Tapes')).toBe(false);
    expect(isSpinOffTitle('Fear the Hollow Dead', 'Fear the Hollow Dead')).toBe(false);
    expect(isSpinOffTitle('Moth-Man', 'Moth')).toBe(false);
  });
});

describe('isTypoVariant (file-name fallback for folder typos)', () => {
  it('accepts one-letter typos and rejects different titles', async () => {
    const { isTypoVariant } = await import('../src/metadata/matcher');
    expect(isTypoVariant('Profesor Vantage in the Labyrinth of Echoes', 'Professor Vantage in the Labyrinth of Echoes')).toBe(true);
    expect(isTypoVariant('Sentinels Invinity Siege', 'Sentinels Infinity Siege')).toBe(true);
    expect(isTypoVariant('Bee Man and the Was Hivemind', 'Bee-Man and the Wasp Hivemind')).toBe(true);
    expect(isTypoVariant('The Reckonning', 'The Reckoning')).toBe(true);
    expect(isTypoVariant('The Hollow Dead - The Oath', 'Hollow Dead Webisodes')).toBe(false);
    expect(isTypoVariant('The Hollow Dead - Long Night', 'The Hollow Dead Webisodes Long Night')).toBe(false);
    expect(isTypoVariant('THDU', 'The Hollow Dead Universe')).toBe(false);
  });
});

describe('specials in file names', () => {
  it('reads "Special 2" and "SP03" as season 0', () => {
    expect(episode('Show (2019)/Show - Special 2 - Behind the Scenes.mkv')).toMatchObject({ season: 0, episode: 2 });
    expect(episode('Show (2019)/Show.SP03.720p.mkv')).toMatchObject({ season: 0, episode: 3 });
    expect(episode('Show (2019)/Specials/Show - Specials 01.mkv')).toMatchObject({ season: 0, episode: 1 });
  });
  it('leaves words that only contain "sp" alone', () => {
    const r = episode('Show (2019)/Season 01/Show - S01E04 - Spectre.mkv');
    expect(r).toMatchObject({ season: 1, episode: 4 });
  });
});

describe('sidecars: a folder named like the video', () => {
  it('is not a Subs folder', () => {
    const v = '/m/Big Buck Test (2008)/Big Buck Test (2008).mp4';
    expect(matchSidecar(v, '/m/Big Buck Test (2008)/Other.en.srt')).toBeNull();
    expect(matchSidecar(v, '/m/Big Buck Test (2008)/Subs/Big Buck Test (2008)/2_English.srt')).toMatchObject({ language: 'eng' });
  });
});
