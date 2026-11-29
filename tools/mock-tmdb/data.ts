/**
 * Deterministic, invented catalogue for the mock TMDB server. Ids and titles
 * match tools/fixtures/SPEC.md. Decoys (ids 9001xx / 9101xx) share titles with
 * real fixtures but have other years, so year matching matters.
 */

export const MOVIE_GENRES = [
  { id: 28, name: 'Action' },
  { id: 12, name: 'Adventure' },
  { id: 16, name: 'Animation' },
  { id: 35, name: 'Comedy' },
  { id: 80, name: 'Crime' },
  { id: 99, name: 'Documentary' },
  { id: 18, name: 'Drama' },
  { id: 10751, name: 'Family' },
  { id: 14, name: 'Fantasy' },
  { id: 36, name: 'History' },
  { id: 27, name: 'Horror' },
  { id: 10402, name: 'Music' },
  { id: 9648, name: 'Mystery' },
  { id: 10749, name: 'Romance' },
  { id: 878, name: 'Science Fiction' },
  { id: 10770, name: 'TV Movie' },
  { id: 53, name: 'Thriller' },
  { id: 10752, name: 'War' },
  { id: 37, name: 'Western' },
];

export const TV_GENRES = [
  { id: 10759, name: 'Action & Adventure' },
  { id: 16, name: 'Animation' },
  { id: 35, name: 'Comedy' },
  { id: 80, name: 'Crime' },
  { id: 99, name: 'Documentary' },
  { id: 18, name: 'Drama' },
  { id: 10751, name: 'Family' },
  { id: 10762, name: 'Kids' },
  { id: 9648, name: 'Mystery' },
  { id: 10763, name: 'News' },
  { id: 10764, name: 'Reality' },
  { id: 10765, name: 'Sci-Fi & Fantasy' },
  { id: 10766, name: 'Soap' },
  { id: 10767, name: 'Talk' },
  { id: 10768, name: 'War & Politics' },
  { id: 37, name: 'Western' },
];

export interface CompanySeed {
  id: number;
  name: string;
  origin_country: string;
}

export const COMPANIES: CompanySeed[] = [
  { id: 930001, name: 'Lumen Field Pictures', origin_country: 'GB' },
  { id: 930002, name: 'Harrow & Vane', origin_country: 'GB' },
  { id: 930003, name: 'Kestrel Films', origin_country: 'IE' },
  { id: 930004, name: 'Blue Hour Studios', origin_country: 'US' },
  { id: 930005, name: 'Nordlys Film', origin_country: 'NO' },
];

export const NETWORKS: CompanySeed[] = [
  { id: 940001, name: 'Northlight', origin_country: 'GB' },
  { id: 940002, name: 'Channel Meridian', origin_country: 'GB' },
];

export interface PersonSeed {
  id: number;
  name: string;
  gender: 1 | 2;
  department: 'Acting' | 'Directing' | 'Writing';
  birthday: string;
  place_of_birth: string;
  biography: string;
  popularity: number;
}

export const PEOPLE: PersonSeed[] = [
  {
    id: 920001,
    name: 'Mara Lindqvist',
    gender: 1,
    department: 'Acting',
    birthday: '1984-03-12',
    place_of_birth: 'Gothenburg, Sweden',
    popularity: 31.4,
    biography:
      'Mara Lindqvist trained at the Malmö Theatre Academy before a run of Scandinavian stage roles. Her international breakthrough came with the alpine drama Chroma Peak, and she has since alternated between intimate dramas and large-scale science fiction.',
  },
  {
    id: 920002,
    name: 'Tomasz Okafor',
    gender: 2,
    department: 'Acting',
    birthday: '1979-11-02',
    place_of_birth: 'Łódź, Poland',
    popularity: 18.9,
    biography:
      'Polish-Nigerian actor Tomasz Okafor is known for quietly menacing character work in crime thrillers, including Tidewater and Night Market. He also appears as the enigmatic Mr. Kessler in the series Signal Lost.',
  },
  {
    id: 920003,
    name: 'Elise Navarro',
    gender: 1,
    department: 'Acting',
    birthday: '1991-06-23',
    place_of_birth: 'Valencia, Spain',
    popularity: 42.7,
    biography:
      'Elise Navarro began acting in Spanish television before moving to London. Critics singled out her performance as an undercover officer in Night Market, and she leads the fantasy epic Ember & Ash.',
  },
  {
    id: 920004,
    name: 'Jonah Whitcombe',
    gender: 2,
    department: 'Acting',
    birthday: '1988-01-30',
    place_of_birth: 'Bristol, England, UK',
    popularity: 22.1,
    biography:
      'Jonah Whitcombe is a British actor and voice artist. He voiced the title role in the animated comedy Big Buck Test and has since played soldiers, scientists and one very tired detective sergeant.',
  },
  {
    id: 920005,
    name: 'Priya Raman',
    gender: 1,
    department: 'Acting',
    birthday: '1986-09-14',
    place_of_birth: 'Leicester, England, UK',
    popularity: 27.3,
    biography:
      'Priya Raman studied physics before turning to drama, a background she credits for her affinity with science fiction. She led Orbit and Quiet Engines and is a regular in the series Signal Lost.',
  },
  {
    id: 920006,
    name: 'Callum Reyes',
    gender: 2,
    department: 'Acting',
    birthday: '1993-04-07',
    place_of_birth: 'Glasgow, Scotland, UK',
    popularity: 25.6,
    biography:
      'Glaswegian actor Callum Reyes made his screen debut in the First World War drama The Long Field. He is known for restless, physical performances in thrillers and adventure films.',
  },
  {
    id: 920007,
    name: 'Ines Duarte',
    gender: 1,
    department: 'Acting',
    birthday: '1975-12-19',
    place_of_birth: 'Porto, Portugal',
    popularity: 15.2,
    biography:
      'Ines Duarte is a Portuguese actor with a long stage career in Lisbon and London. On screen she is best known as the unflappable Inspector Clara Vaz in Glass Harbor and as the lead of the coastal series Harbour Lights.',
  },
  {
    id: 920008,
    name: 'Felix Hartmann',
    gender: 2,
    department: 'Acting',
    birthday: '1969-08-05',
    place_of_birth: 'Hamburg, Germany',
    popularity: 19.8,
    biography:
      'Felix Hartmann is a German actor and director. After decades of supporting roles he directed the science-fiction thriller Orbit and the mystery Glass Harbor, while continuing to act in both genres.',
  },
  {
    id: 920009,
    name: 'Saoirse Kelleher',
    gender: 1,
    department: 'Acting',
    birthday: '1997-02-28',
    place_of_birth: 'Cork, Ireland',
    popularity: 34.5,
    biography:
      'Saoirse Kelleher was cast in Paper Lanterns straight out of drama school. Her work spans romance, crime and science fiction, and she plays the sharp-witted Orla Quinn in Signal Lost.',
  },
  {
    id: 920010,
    name: 'Daniel Osei',
    gender: 2,
    department: 'Acting',
    birthday: '1982-10-10',
    place_of_birth: 'Accra, Ghana',
    popularity: 29.0,
    biography:
      'Daniel Osei moved to Manchester as a teenager and began acting in community theatre. He is known for warm, grounded performances, from the astronaut Kofi Mensah in Orbit to the lead of Signal Lost.',
  },
  {
    id: 920011,
    name: 'Hana Kimura',
    gender: 1,
    department: 'Directing',
    birthday: '1977-05-21',
    place_of_birth: 'Sapporo, Japan',
    popularity: 12.4,
    biography:
      'Hana Kimura is a director and screenwriter whose films are noted for their use of landscape and colour. Her credits include Chroma Peak, Night Market, Saltwater, Quiet Engines and Ember & Ash.',
  },
  {
    id: 920012,
    name: 'Rupert Vale',
    gender: 2,
    department: 'Writing',
    birthday: '1971-07-16',
    place_of_birth: 'Norwich, England, UK',
    popularity: 10.7,
    biography:
      'Rupert Vale is an English writer and director. He wrote and directed the animated comedy Big Buck Test and created the television series Signal Lost.',
  },
];

export type CertGB = 'U' | 'PG' | '12A' | '15' | '18';

export interface CastSeed {
  person: number;
  character: string;
}

export interface CrewSeed {
  person: number;
  job: string;
  department: string;
}

export interface MovieSeed {
  id: number;
  title: string;
  original_title?: string;
  original_language: string;
  release_date: string;
  runtime: number;
  genres: number[];
  overview: string;
  tagline: string;
  cert: CertGB;
  vote_average: number;
  vote_count: number;
  popularity: number;
  budget: number;
  revenue: number;
  companies: number[];
  countries: string[];
  cast: CastSeed[];
  crew: CrewSeed[];
  decoy?: boolean;
}

const dir = (person: number): CrewSeed => ({ person, job: 'Director', department: 'Directing' });
const writer = (person: number): CrewSeed => ({ person, job: 'Screenplay', department: 'Writing' });
const c = (person: number, character: string): CastSeed => ({ person, character });

export const MOVIES: MovieSeed[] = [
  {
    id: 900001,
    title: 'Big Buck Test',
    original_language: 'en',
    release_date: '2008-05-30',
    runtime: 88,
    genres: [16, 35, 10751],
    cert: 'PG',
    vote_average: 7.1,
    vote_count: 2140,
    popularity: 24.6,
    budget: 18_000_000,
    revenue: 61_300_000,
    companies: [930004],
    countries: ['US', 'GB'],
    tagline: 'One big rabbit. Three small problems.',
    overview:
      'When three mischievous forest critters spoil his perfect spring morning, a gentle giant of a rabbit abandons his peaceful routine and plots an elaborate, increasingly ridiculous revenge.',
    cast: [
      c(920004, 'Buck (voice)'),
      c(920009, 'Frankie (voice)'),
      c(920010, 'Rinky (voice)'),
      c(920006, 'Gimera (voice)'),
    ],
    crew: [dir(920012), writer(920012)],
  },
  {
    id: 900002,
    title: 'Chroma Peak',
    original_language: 'en',
    release_date: '2021-10-08',
    runtime: 128,
    genres: [12, 18, 53],
    cert: '12A',
    vote_average: 7.6,
    vote_count: 3318,
    popularity: 58.3,
    budget: 42_000_000,
    revenue: 155_800_000,
    companies: [930001, 930005],
    countries: ['GB', 'NO'],
    tagline: 'Some colours are only seen once.',
    overview:
      'A disgraced mountain photographer returns to the Norwegian peak that ended her career, determined to capture a rare atmospheric light that appears only once a decade, before a closing storm makes the climb impossible.',
    cast: [
      c(920001, 'Signe Halvorsen'),
      c(920002, 'Piotr Baran'),
      c(920007, 'Dr. Lúcia Matos'),
      c(920008, 'Konrad Weiss'),
      c(920003, 'Ana Ferreira'),
    ],
    crew: [dir(920011), writer(920011), writer(920012)],
  },
  {
    id: 900003,
    title: 'Orbit',
    original_language: 'en',
    release_date: '2022-03-18',
    runtime: 104,
    genres: [878, 53, 18],
    cert: '15',
    vote_average: 6.9,
    vote_count: 1876,
    popularity: 21.5,
    budget: 35_000_000,
    revenue: 88_000_000,
    companies: [930004],
    countries: ['US'],
    tagline: 'Four hundred kilometres up. Nowhere to go.',
    overview:
      'After debris cripples their station, two astronauts must decide who boards the single remaining return capsule while mission control races to find another way home.',
    cast: [
      c(920005, 'Commander Asha Rao'),
      c(920010, 'Kofi Mensah'),
      c(920001, 'Ingrid Solberg'),
      c(920006, 'Ewan Doyle'),
    ],
    crew: [dir(920008), writer(920012)],
  },
  {
    id: 900004,
    title: 'Night Market',
    original_language: 'en',
    release_date: '2019-11-15',
    runtime: 111,
    genres: [80, 53, 18],
    cert: '18',
    vote_average: 7.3,
    vote_count: 2604,
    popularity: 33.9,
    budget: 12_000_000,
    revenue: 47_200_000,
    companies: [930002],
    countries: ['GB'],
    tagline: 'Everything is for sale after midnight.',
    overview:
      'An undercover officer embedded in a sprawling after-dark market finds that the smuggling ring she was sent to expose is protected by someone in her own unit.',
    cast: [
      c(920003, 'Lena Ortiz'),
      c(920002, 'Viktor Novak'),
      c(920010, 'Samuel Adjei'),
      c(920009, 'Niamh Brady'),
    ],
    crew: [dir(920011), writer(920011)],
  },
  {
    id: 900005,
    title: 'Paper Lanterns',
    original_language: 'en',
    release_date: '2015-02-13',
    runtime: 97,
    genres: [10749, 18],
    cert: 'PG',
    vote_average: 7.0,
    vote_count: 1290,
    popularity: 14.1,
    budget: 6_000_000,
    revenue: 19_400_000,
    companies: [930003],
    countries: ['IE', 'GB'],
    tagline: 'Some promises are made to be let go.',
    overview:
      'Over one summer festival in a small harbour town, a lantern maker and a visiting architect keep crossing paths, each hiding the reason they will have to leave when the lights go out.',
    cast: [c(920009, 'Maeve Doherty'), c(920004, 'Tom Ashby'), c(920007, 'Rosa Quintero')],
    crew: [dir(920012), writer(920012)],
  },
  {
    id: 900006,
    title: 'The Long Field',
    original_language: 'en',
    release_date: '2018-11-09',
    runtime: 134,
    genres: [18, 36, 10752],
    cert: '15',
    vote_average: 7.8,
    vote_count: 4021,
    popularity: 27.8,
    budget: 30_000_000,
    revenue: 96_500_000,
    companies: [930001],
    countries: ['GB'],
    tagline: 'Every yard has a name.',
    overview:
      'In the autumn of 1916, a young private and his lieutenant are ordered to hold a stretch of open farmland for one more night, as the line on either side of them quietly disappears.',
    cast: [
      c(920006, 'Pte. Alfie Brennan'),
      c(920004, 'Lt. Henry Marsh'),
      c(920008, 'Sgt. Otto Kranz'),
      c(920002, 'Jan Kowal'),
    ],
    crew: [dir(920012), writer(920012)],
  },
  {
    id: 900007,
    title: 'Saltwater',
    original_language: 'en',
    release_date: '2020-08-21',
    runtime: 101,
    genres: [18, 53, 9648],
    cert: '15',
    vote_average: 6.8,
    vote_count: 980,
    popularity: 16.4,
    budget: 8_000_000,
    revenue: 21_700_000,
    companies: [930005, 930002],
    countries: ['NO', 'GB'],
    tagline: 'The sea keeps what it takes.',
    overview:
      "Two estranged sisters return to their late father's island fish farm and find his records do not match the bodies of water he swore he never left.",
    cast: [c(920001, 'Kari Eide'), c(920005, 'Meera Shah'), c(920006, 'Rory McLeod')],
    crew: [dir(920011), writer(920011)],
  },
  {
    id: 900008,
    title: 'Glass Harbor',
    original_language: 'en',
    release_date: '2017-09-29',
    runtime: 118,
    genres: [9648, 18, 80],
    cert: '12A',
    vote_average: 7.2,
    vote_count: 1733,
    popularity: 19.2,
    budget: 15_000_000,
    revenue: 52_100_000,
    companies: [930003],
    countries: ['IE'],
    tagline: 'Nothing here is as clear as it looks.',
    overview:
      'An inspector investigating a disappearance in a glassblowing village realises the only witness is a mirror-maker who swears she saw the crime reflected before it happened.',
    cast: [
      c(920007, 'Inspector Clara Vaz'),
      c(920003, 'Sofia Lind'),
      c(920010, 'Marcus Bell'),
      c(920002, 'Henryk Wolny'),
    ],
    crew: [dir(920008), writer(920012)],
  },
  {
    id: 900009,
    title: 'Quiet Engines',
    original_language: 'en',
    release_date: '2023-06-02',
    runtime: 122,
    genres: [878, 18, 12],
    cert: '12A',
    vote_average: 7.4,
    vote_count: 2210,
    popularity: 45.0,
    budget: 55_000_000,
    revenue: 171_900_000,
    companies: [930001, 930004],
    countries: ['GB', 'US'],
    tagline: 'The future will not make a sound.',
    overview:
      'A reclusive engineer and the scientist sent to shut down his silent propulsion experiment travel across a drowned England to prove the machine works before it is seized.',
    cast: [
      c(920005, 'Dr. Nila Iyer'),
      c(920004, 'Arthur Penhaligon'),
      c(920009, 'Wren'),
      c(920008, 'The Engineer'),
    ],
    crew: [dir(920011), writer(920011)],
  },
  {
    id: 900010,
    title: 'Tidewater',
    original_language: 'en',
    release_date: '2012-04-20',
    runtime: 109,
    genres: [53, 80, 9648],
    cert: '18',
    vote_average: 6.6,
    vote_count: 1458,
    popularity: 12.3,
    budget: 9_000_000,
    revenue: 24_900_000,
    companies: [930002],
    countries: ['GB'],
    tagline: 'Twice a day, the truth comes in.',
    overview:
      'A detective on a tidal island has six hours between crossings to find out which of the stranded residents killed the man found on the causeway.',
    cast: [c(920002, 'Det. Marek Wolski'), c(920003, 'Isabel Cruz'), c(920006, 'Danny Price')],
    crew: [dir(920012), writer(920012)],
  },
  {
    id: 900011,
    title: 'Ember & Ash',
    original_language: 'en',
    release_date: '2024-12-13',
    runtime: 141,
    genres: [14, 12, 28],
    cert: '12A',
    vote_average: 7.5,
    vote_count: 3870,
    popularity: 88.7,
    budget: 120_000_000,
    revenue: 402_600_000,
    companies: [930001, 930004],
    countries: ['GB', 'US'],
    tagline: 'From the last fire, a kingdom.',
    overview:
      'An exiled queen and a reluctant fire-keeper cross a kingdom buried in ash to relight the forge that once held back the winter, pursued by the witch who put it out.',
    cast: [
      c(920003, 'Queen Ysolde'),
      c(920006, 'Tamsin'),
      c(920001, 'The Ashen Witch'),
      c(920010, 'Brannoc'),
      c(920007, 'Mother Ilse'),
    ],
    crew: [dir(920011), writer(920011), writer(920012)],
  },

  // Decoys: similar titles, other years.
  {
    id: 900101,
    title: 'Orbit',
    original_language: 'en',
    release_date: '1997-07-11',
    decoy: true,
    runtime: 96,
    genres: [878, 28],
    cert: '18',
    vote_average: 5.4,
    vote_count: 412,
    popularity: 48.2,
    budget: 25_000_000,
    revenue: 31_000_000,
    companies: [930004],
    countries: ['US'],
    tagline: 'Mission: survive.',
    overview:
      "A team of mercenaries hired to retake a hijacked orbital weapons platform discovers the hijackers are the platform's original crew.",
    cast: [c(920008, 'Colonel Brandt'), c(920002, 'Rusk')],
    crew: [dir(920012)],
  },
  {
    id: 900102,
    title: 'Night Market',
    original_language: 'en',
    release_date: '2003-05-02',
    decoy: true,
    runtime: 92,
    genres: [18, 10749],
    cert: '15',
    vote_average: 6.1,
    vote_count: 133,
    popularity: 5.8,
    budget: 0,
    revenue: 0,
    companies: [930003],
    countries: ['IE'],
    tagline: 'Two strangers. One long night.',
    overview:
      'A street-food cook and a stranded tourist spend one long night wandering a coastal market, talking about everything except why neither of them wants to go home.',
    cast: [c(920007, 'Carmen'), c(920004, 'Will')],
    crew: [dir(920011)],
  },
  {
    id: 900103,
    title: 'Saltwater',
    original_language: 'en',
    release_date: '2009-03-27',
    decoy: true,
    runtime: 78,
    genres: [99],
    cert: 'PG',
    vote_average: 6.9,
    vote_count: 41,
    popularity: 3.2,
    budget: 0,
    revenue: 0,
    companies: [930005],
    countries: ['NO'],
    tagline: 'A year on the North Atlantic.',
    overview:
      'A documentary following the crew of a Norwegian trawler through a year of storms, quotas and long quiet nights.',
    cast: [c(920008, 'Narrator (voice)')],
    crew: [dir(920008)],
  },
  {
    id: 900104,
    title: 'Tidewater',
    original_language: 'en',
    release_date: '1988-10-14',
    decoy: true,
    runtime: 101,
    genres: [53],
    cert: '15',
    vote_average: 5.9,
    vote_count: 87,
    popularity: 4.4,
    budget: 4_000_000,
    revenue: 3_100_000,
    companies: [930002],
    countries: ['GB'],
    tagline: 'The water is rising.',
    overview:
      'A lock-keeper on a flooding canal becomes the only witness to a robbery and must decide whether to open the gates.',
    cast: [c(920008, 'Albert Crane'), c(920007, 'June')],
    crew: [dir(920012)],
  },
  {
    id: 900105,
    title: 'Glass Harbor: Undertow',
    original_language: 'en',
    release_date: '2019-10-25',
    decoy: true,
    runtime: 112,
    genres: [9648, 80],
    cert: '15',
    vote_average: 6.3,
    vote_count: 604,
    popularity: 11.7,
    budget: 18_000_000,
    revenue: 29_800_000,
    companies: [930003],
    countries: ['IE'],
    tagline: 'The harbour remembers.',
    overview:
      'Inspector Clara Vaz returns to the village two years later when a body surfaces beneath the new pier.',
    cast: [c(920007, 'Inspector Clara Vaz'), c(920010, 'Marcus Bell')],
    crew: [dir(920008)],
  },
  {
    id: 900106,
    title: 'Big Buck Test Returns',
    original_language: 'en',
    release_date: '2012-06-15',
    decoy: true,
    runtime: 84,
    genres: [16, 35, 10751],
    cert: 'U',
    vote_average: 5.8,
    vote_count: 702,
    popularity: 9.9,
    budget: 22_000_000,
    revenue: 40_100_000,
    companies: [930004],
    countries: ['US'],
    tagline: "He's back. And bigger.",
    overview: "Buck's quiet retirement is interrupted when the critters return with cousins.",
    cast: [c(920004, 'Buck (voice)'), c(920010, 'Rinky (voice)')],
    crew: [dir(920012)],
  },
  {
    id: 900107,
    title: 'Ember',
    original_language: 'en',
    release_date: '2016-01-22',
    decoy: true,
    runtime: 99,
    genres: [14, 18],
    cert: '12A',
    vote_average: 6.0,
    vote_count: 256,
    popularity: 7.1,
    budget: 10_000_000,
    revenue: 12_500_000,
    companies: [930002],
    countries: ['GB'],
    tagline: 'Keep it burning.',
    overview:
      'A girl who can hold fire in her hands is hidden by her village during the longest winter in memory.',
    cast: [c(920009, 'Edie'), c(920007, 'Grandmother')],
    crew: [dir(920011)],
  },
];

export interface EpisodeSeed {
  episode_number: number;
  name: string;
  air_date: string;
  runtime: number;
  overview: string;
}

export interface SeasonSeed {
  season_number: number;
  name: string;
  air_date: string;
  overview: string;
  episodes: EpisodeSeed[];
}

export interface ShowSeed {
  id: number;
  name: string;
  original_language: string;
  first_air_date: string;
  status: 'Ended' | 'Returning Series';
  genres: number[];
  overview: string;
  tagline: string;
  rating: { GB: string; US: string };
  vote_average: number;
  vote_count: number;
  popularity: number;
  episode_run_time: number[];
  networks: number[];
  companies: number[];
  countries: string[];
  created_by: number[];
  tvdb_id: number;
  cast: CastSeed[];
  crew: CrewSeed[];
  seasons: SeasonSeed[];
  decoy?: boolean;
}

const ep = (
  episode_number: number,
  name: string,
  air_date: string,
  runtime: number,
  overview: string,
): EpisodeSeed => ({
  episode_number,
  name,
  air_date,
  runtime,
  overview,
});

export const SHOWS: ShowSeed[] = [
  {
    id: 910001,
    name: 'Signal Lost',
    original_language: 'en',
    first_air_date: '2019-09-15',
    status: 'Returning Series',
    genres: [10765, 9648, 18],
    rating: { GB: '15', US: 'TV-14' },
    vote_average: 8.1,
    vote_count: 1520,
    popularity: 64.2,
    episode_run_time: [42],
    networks: [940001],
    companies: [930001],
    countries: ['GB'],
    created_by: [920012],
    tvdb_id: 391001,
    tagline: 'Somebody is still transmitting.',
    overview:
      'When a remote listening station on the Shetland coast starts receiving broadcasts from a ship that sank in 1974, a disillusioned radio engineer and a local teacher try to answer before the signal fades.',
    cast: [
      c(920010, 'Elias Mwangi'),
      c(920001, 'Dr. Freya Lund'),
      c(920009, 'Orla Quinn'),
      c(920005, 'Jas Kaur'),
      c(920002, 'Mr. Kessler'),
    ],
    crew: [
      { person: 920012, job: 'Executive Producer', department: 'Production' },
      { person: 920011, job: 'Director', department: 'Directing' },
    ],
    seasons: [
      {
        season_number: 0,
        name: 'Specials',
        air_date: '2020-02-01',
        overview: 'Bonus material and behind-the-scenes features.',
        episodes: [
          ep(
            1,
            'Behind the Scenes',
            '2020-02-01',
            24,
            'The cast and crew return to the Shetland locations to talk about making the first season.',
          ),
        ],
      },
      {
        season_number: 1,
        name: 'Season 1',
        air_date: '2019-09-15',
        overview: 'A dead ship starts broadcasting, and the people of Haroldsvoe start listening.',
        episodes: [
          ep(
            1,
            'Pilot',
            '2019-09-15',
            48,
            'Engineer Elias Mwangi arrives to decommission the Haroldsvoe listening station on the night it picks up a distress call from the MV Aurora, lost forty-five years ago.',
          ),
          ep(
            2,
            'The Tower',
            '2019-09-22',
            43,
            'Orla insists the broadcasts are coming from the old lighthouse tower, while Freya finds the station logs have been altered.',
          ),
          ep(
            3,
            'Two Nights (Part 1)',
            '2019-09-29',
            41,
            "A storm cuts the island off. On the first night, the Aurora's radio operator begins naming people who are still alive.",
          ),
          ep(
            4,
            'Two Nights (Part 2)',
            '2019-10-06',
            44,
            'On the second night, Elias answers the signal, and something answers back.',
          ),
        ],
      },
      {
        season_number: 2,
        name: 'Season 2',
        air_date: '2021-09-26',
        overview: 'Two years later, the signal returns on a different frequency.',
        episodes: [
          ep(
            1,
            'Return',
            '2021-09-26',
            46,
            'Elias comes back to Shetland when Jas reports that the station has started transmitting on its own.',
          ),
          ep(
            2,
            'Static',
            '2021-10-03',
            42,
            'Kessler offers Freya a way to decode the new broadcasts, at a price.',
          ),
        ],
      },
    ],
  },
  {
    id: 910002,
    name: 'Harbour Lights',
    original_language: 'en',
    first_air_date: '2016-03-06',
    status: 'Ended',
    genres: [18, 80],
    rating: { GB: '12', US: 'TV-14' },
    vote_average: 7.4,
    vote_count: 388,
    popularity: 13.8,
    episode_run_time: [48],
    networks: [940002],
    companies: [930002],
    countries: ['GB'],
    created_by: [920011],
    tvdb_id: 391002,
    tagline: 'Every light hides a story.',
    overview:
      'In a Cornish fishing town, a retired harbourmaster and a newly posted detective sergeant investigate a string of thefts that lead back to a shipwreck everyone in town agreed to forget.',
    cast: [
      c(920007, 'Morwenna Trevail'),
      c(920004, 'DS Kit Pascoe'),
      c(920008, 'Edgar Holt'),
      c(920009, 'Tamsin Rowe'),
    ],
    crew: [{ person: 920011, job: 'Director', department: 'Directing' }],
    seasons: [
      {
        season_number: 1,
        name: 'Season 1',
        air_date: '2016-03-06',
        overview:
          'A newly posted detective sergeant and a retired harbourmaster form an unlikely partnership.',
        episodes: [
          ep(
            1,
            'Low Water',
            '2016-03-06',
            49,
            'DS Kit Pascoe arrives in Porthkennack on the day a boat is stripped of its engine in broad daylight.',
          ),
          ep(
            2,
            "The Keeper's Daughter",
            '2016-03-13',
            47,
            "Morwenna recognises a stolen ship's bell from a wreck her father refused to talk about.",
          ),
          ep(
            3,
            'Fog Signal',
            '2016-03-20',
            50,
            'With the fog in, Kit and Morwenna set a trap at the old lighthouse.',
          ),
        ],
      },
    ],
  },

  // Decoys
  {
    id: 910101,
    name: 'Harbour Lights',
    original_language: 'en',
    first_air_date: '1999-01-10',
    status: 'Ended',
    decoy: true,
    genres: [18],
    rating: { GB: 'PG', US: 'TV-PG' },
    vote_average: 6.2,
    vote_count: 47,
    popularity: 4.9,
    episode_run_time: [50],
    networks: [940002],
    companies: [930002],
    countries: ['GB'],
    created_by: [920012],
    tvdb_id: 391101,
    tagline: '',
    overview:
      'A harbourmaster on the south coast deals with smugglers, storms and the town council.',
    cast: [c(920008, 'Mel Bevan'), c(920007, 'Ruth Gregory')],
    crew: [{ person: 920012, job: 'Director', department: 'Directing' }],
    seasons: [
      {
        season_number: 1,
        name: 'Series 1',
        air_date: '1999-01-10',
        overview: '',
        episodes: [
          ep(1, 'Episode 1', '1999-01-10', 50, 'A new harbourmaster takes over.'),
          ep(2, 'Episode 2', '1999-01-17', 50, 'A yacht goes missing in a storm.'),
        ],
      },
    ],
  },
  {
    id: 910102,
    name: 'Lost Signal',
    original_language: 'en',
    first_air_date: '2020-04-12',
    status: 'Ended',
    decoy: true,
    genres: [10765, 9648],
    rating: { GB: '15', US: 'TV-MA' },
    vote_average: 6.5,
    vote_count: 210,
    popularity: 9.4,
    episode_run_time: [30],
    networks: [940001],
    companies: [930004],
    countries: ['US'],
    created_by: [920008],
    tvdb_id: 391102,
    tagline: 'Can you hear me now?',
    overview:
      'A podcast host investigating a numbers station realises the broadcasts are describing her own life.',
    cast: [c(920003, 'Dana Reyes'), c(920006, 'Cole')],
    crew: [{ person: 920008, job: 'Director', department: 'Directing' }],
    seasons: [
      {
        season_number: 1,
        name: 'Season 1',
        air_date: '2020-04-12',
        overview: '',
        episodes: [
          ep(
            1,
            'Numbers',
            '2020-04-12',
            30,
            'Dana hears her own address read out on a shortwave broadcast.',
          ),
          ep(
            2,
            'Carrier Wave',
            '2020-04-19',
            31,
            'Cole tracks the transmitter to a farm that does not exist.',
          ),
        ],
      },
    ],
  },
  {
    id: 910103,
    name: 'Signal',
    original_language: 'en',
    first_air_date: '2014-10-05',
    status: 'Ended',
    decoy: true,
    genres: [80, 18],
    rating: { GB: '15', US: 'TV-14' },
    vote_average: 7.0,
    vote_count: 96,
    popularity: 6.6,
    episode_run_time: [45],
    networks: [940002],
    companies: [930003],
    countries: ['IE'],
    created_by: [920011],
    tvdb_id: 391103,
    tagline: '',
    overview:
      'A cold-case detective receives calls on a broken police radio from an officer in 1989.',
    cast: [c(920002, 'DI Frank Keane'), c(920009, 'Garda Aoife Byrne')],
    crew: [{ person: 920011, job: 'Director', department: 'Directing' }],
    seasons: [
      {
        season_number: 1,
        name: 'Season 1',
        air_date: '2014-10-05',
        overview: '',
        episodes: [
          ep(1, 'Static', '2014-10-05', 45, 'The radio crackles to life.'),
          ep(2, 'Callsign', '2014-10-12', 46, 'Frank tests whether the voice is real.'),
        ],
      },
    ],
  },
];

export const US_CERT: Record<CertGB, string> = {
  U: 'G',
  PG: 'PG',
  '12A': 'PG-13',
  '15': 'R',
  '18': 'R',
};

export function imdbForMovie(id: number): string {
  return `tt${String(id).padStart(7, '0')}`;
}
export function imdbForShow(id: number): string {
  return `tt${String(id).padStart(7, '0')}`;
}
export function imdbForPerson(id: number): string {
  return `nm${String(id).padStart(7, '0')}`;
}
