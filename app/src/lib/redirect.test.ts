import { describe, expect, it } from 'vitest'
import { pastMonth, NOTE_ANOM, NOTE_LATEST, NOTE_NO_PLACE, NOTE_RANGE, NOTE_THEN_NOW, NOTE_WINDOW, OM_ORIGIN, redirectFor, STAT_MAP } from './redirect'
import { decodeHash, encodeHash } from './permalink'
import { lensHash } from './view'

const I = 'https://oceanmetrics.io/indicators/'

// a Statistics link lands on the Map (the grid layer cut to the place); `alt` is the Place view
const NOW = new Date('2026-12-19T12:00:00Z')
const mapOf = (place: string, ds: string, v: string, stat = 'mean', t = '') =>
  `${I}#view=map&ind=erddap:${ds}:${v}:${stat}&pi=${place}&place=${place}&grain=month&layer=grid:${ds}:${v}${t ? '&t=' + t : ''}`
const placeOf = (place: string, ds: string, v: string, stat = 'mean', coll = '') =>
  `${I}#view=place&place=${place}${coll ? '&coll=' + coll : ''}&ind=erddap:${ds}:${v}:${stat}`

describe('redirectFor: Statistics -> the Indicators Map (grid layer), the Place view as alt', () => {
  it('maps place, dataset and variable to view=map&ind=&pi=&place=&grain=month&layer=grid:<dataset>:<variable>', () => {
    expect(redirectFor('#place=NMS:FKNMS&dataset=erddap/dhw_5km&variable=CRW_SST', undefined, NOW)).toEqual({
      url: mapOf('NMS:FKNMS', 'dhw_5km', 'CRW_SST'), exact: true, alt: placeOf('NMS:FKNMS', 'dhw_5km', 'CRW_SST'),
    })
  })
  it('LEG-01 regression: the legacy Statistics link of the audit lands on the Map, with t from a past "to"', () => {
    const r = redirectFor('#place=NMS:FKNMS&dataset=erddap/dhw_5km&variable=CRW_SST&from=2026-11-18&to=2026-12-17', undefined, NOW)
    // 2026-12 is the current month in NOW: no t, the Map opens on the latest step
    expect(r.url).toBe('https://oceanmetrics.io/indicators/#view=map&ind=erddap:dhw_5km:CRW_SST:mean&pi=NMS:FKNMS&place=NMS:FKNMS&grain=month&layer=grid:dhw_5km:CRW_SST')
    expect(r.alt).toBe(placeOf('NMS:FKNMS', 'dhw_5km', 'CRW_SST'))
    expect(r.exact).toBe(false)
    expect(r.url).not.toContain('view=place')
  })
  it('t is the month of "to" when that month is earlier than the current month', () => {
    const r = redirectFor('#place=NMS:FKNMS&dataset=erddap/dhw_5km&variable=CRW_SST&from=2026-05-28&to=2026-06-26', undefined, NOW)
    expect(r.url).toBe(mapOf('NMS:FKNMS', 'dhw_5km', 'CRW_SST', 'mean', '2026-06'))
    expect(r.note).toBe(NOTE_WINDOW)
    expect(r.exact).toBe(false)
  })
  it('a "to" in the current or a later month, or a malformed one, leaves t out', () => {
    for (const to of ['2026-12-01', '2027-01-15', 'soon', '2026-13-01'])
      expect(redirectFor(`#place=NMS:FKNMS&to=${to}`, undefined, NOW).url).toBe(mapOf('NMS:FKNMS', 'dhw_5km', 'CRW_SST'))
    expect(pastMonth('2026-11-30', NOW)).toBe('2026-11')
    expect(pastMonth(null, NOW)).toBe('')
  })
  it('strips the erddap/ prefix from the dataset and accepts one without it', () => {
    for (const d of ['erddap/cmems_altimetry', 'cmems_altimetry'])
      expect(redirectFor(`#place=NMS:CINMS&dataset=${d}&variable=tob`).url).toBe(mapOf('NMS:CINMS', 'cmems_altimetry', 'tob'))
  })
  it('keeps coll in the Place view (alt), between place and ind', () => {
    const r = redirectFor('#place=MRGID:8439&coll=mr_eez&dataset=erddap/dhw_5km&variable=CRW_SST')
    expect(r.url).toBe(mapOf('MRGID:8439', 'dhw_5km', 'CRW_SST'))
    expect(r.alt).toBe(placeOf('MRGID:8439', 'dhw_5km', 'CRW_SST', 'mean', 'mr_eez'))
  })
  it('maps mean_wt and an absent stat to mean, and mean to mean_unw', () => {
    const h = '#place=NMS:FKNMS&dataset=erddap/dhw_5km&variable=CRW_SST'
    expect(redirectFor(h + '&stat=mean_wt').url).toContain('ind=erddap:dhw_5km:CRW_SST:mean&')
    expect(redirectFor(h).url).toContain('ind=erddap:dhw_5km:CRW_SST:mean&')
    expect(redirectFor(h + '&stat=mean').url).toContain('ind=erddap:dhw_5km:CRW_SST:mean_unw&')
  })
  it('leaves min, max, p10, p90 and sd unchanged', () => {
    for (const s of ['min', 'max', 'p10', 'p90', 'sd'])
      expect(redirectFor(`#place=NMS:FKNMS&dataset=erddap/dhw_5km&variable=CRW_SST&stat=${s}`)).toEqual({
        url: mapOf('NMS:FKNMS', 'dhw_5km', 'CRW_SST', s), exact: true, alt: placeOf('NMS:FKNMS', 'dhw_5km', 'CRW_SST', s),
      })
    expect(Object.keys(STAT_MAP).sort()).toEqual(['max', 'mean', 'mean_wt', 'min', 'p10', 'p90', 'sd'])
  })
  it('a window (from or to) is not carried whole and says so (exact: false)', () => {
    expect(NOTE_WINDOW).toContain('your date range is not carried over')
    expect(redirectFor('#place=NMS:FKNMS&from=2026-05-28', undefined, NOW).exact).toBe(false)
    expect(redirectFor('#place=NMS:FKNMS&from=2026-05-28', undefined, NOW).url).toBe(mapOf('NMS:FKNMS', 'dhw_5km', 'CRW_SST'))
  })
  it('falls back to the area-weighted mean for an unknown statistic, and says so', () => {
    const r = redirectFor('#place=NMS:FKNMS&dataset=erddap/dhw_5km&variable=CRW_SST&stat=median')
    expect(r.url).toBe(mapOf('NMS:FKNMS', 'dhw_5km', 'CRW_SST'))
    expect(r.exact).toBe(false)
    expect(r.note).toContain('"median"')
  })
  it('uses the app\'s opening dataset and variable (dhw_5km, CRW_SST) when the link names none', () => {
    expect(redirectFor('#place=NMS:CINMS').url).toBe(mapOf('NMS:CINMS', 'dhw_5km', 'CRW_SST'))
  })
  it('drops the pane keys (show, hide) without a note', () => {
    expect(redirectFor('#place=NMS:FKNMS&dataset=erddap/dhw_5km&variable=CRW_SST&show=table&hide=controls,time')).toMatchObject({
      url: mapOf('NMS:FKNMS', 'dhw_5km', 'CRW_SST'), exact: true,
    })
  })
  it('keeps a colon and writes a space or slash in a place id percent-encoded', () => {
    expect(redirectFor('#place=BOEM:OCS-P%200561&dataset=erddap/dhw_5km&variable=CRW_SST').url)
      .toBe(mapOf('BOEM:OCS-P%200561', 'dhw_5km', 'CRW_SST'))
  })
  it('Then vs Now links carry no alt', () => {
    expect(redirectFor('#lens=then-now&place=NMS:FKNMS').alt).toBeUndefined()
  })
})

describe('redirectFor: Then vs Now -> the Map\'s compare link (build week 2: t, t2, swipe, anom)', () => {
  const M = `${I}#view=map&ind=erddap:dhw_5km:CRW_SST:mean`
  it('Now (a year) and the month of md are t, Then is t2, the swipe is carried; not exact (a month, not a day)', () => {
    expect(redirectFor('#lens=then-now&place=NMS:FKNMS&variable=CRW_SST&md=08-05&then=2003-2012&now=2024&swipe=0.35&anom=0')).toEqual({
      url: `${M}&place=NMS:FKNMS&grain=month&layer=grid:dhw_5km:CRW_SST&pal=spectral_r&t=2024-08&t2=2003-2012&swipe=0.35`, exact: false, note: NOTE_THEN_NOW,
    })
    expect(NOTE_THEN_NOW).toBe('Then vs Now opens as the Map\'s compare mode, by month: the day of the year (md) is read as its month')
  })
  it('now=latest leaves t out (the layer\'s latest month), and a Then of more than 12 years says the Map averages 12', () => {
    expect(redirectFor('#lens=then-now&place=NMS:FKNMS&variable=CRW_SST&md=08-05&then=1985-2005&now=latest&swipe=0.5&anom=0')).toEqual({
      url: `${M}&place=NMS:FKNMS&grain=month&layer=grid:dhw_5km:CRW_SST&pal=spectral_r&t2=1985-2005`, exact: false,
      note: [NOTE_THEN_NOW, NOTE_LATEST, NOTE_RANGE].join('; '),
    })
  })
  it('anom=1 (or true) is the Map\'s anom=1, the swipe dropped, and the sign said', () => {
    for (const a of ['1', 'true']) {
      expect(redirectFor(`#lens=then-now&place=NMS:CINMS&md=02-10&then=2003-2012&now=2020&swipe=0.2&anom=${a}`)).toEqual({
        url: `${I}#view=map&ind=erddap:dhw_5km:CRW_SST:mean&place=NMS:CINMS&grain=month&layer=grid:dhw_5km:CRW_SST&pal=spectral_r&t=2020-02&t2=2003-2012&anom=1`,
        exact: false, note: [NOTE_THEN_NOW, NOTE_ANOM].join('; '),
      })
    }
  })
  it('pal=viridis is carried; the default Spectral is the map package\'s spectral_r (red = warm)', () => {
    expect(redirectFor('#lens=then-now&place=NMS:CINMS&then=2003-2012&now=2020&pal=viridis').url).toContain('&pal=viridis&t=2020-08&')
  })
  it('reads the old mode=then-now the same way, with its variable', () => {
    expect(redirectFor('#mode=then-now&place=NMS:CINMS&variable=CRW_BAA&now=2021&then=2003-2012').url)
      .toBe(`${I}#view=map&ind=erddap:dhw_5km:CRW_BAA:mean&place=NMS:CINMS&grain=month&layer=grid:dhw_5km:CRW_BAA&pal=spectral_r&t=2021-08&t2=2003-2012`)
  })
  it('takes the lens defaults when the link names none (CRW_SST, 1985-2005, the latest, 08-05); a malformed key too', () => {
    expect(redirectFor('#lens=then-now&place=NMS:CINMS').url).toBe(`${M}&place=NMS:CINMS&grain=month&layer=grid:dhw_5km:CRW_SST&pal=spectral_r&t2=1985-2005`)
    expect(redirectFor('#lens=then-now&place=NMS:CINMS&md=02-30&then=nope&now=2019').url).toContain('&t=2019-08&t2=1985-2005')
  })
  it('opens the Indicators matrix when no place is named, with both notes', () => {
    expect(redirectFor('#lens=then-now&md=08-05')).toEqual({ url: I, exact: false, note: `${NOTE_THEN_NOW}; ${NOTE_NO_PLACE}` })
  })
  it('the link is a pure function of the hash', () => {
    const h = '#lens=then-now&place=NMS:FKNMS&now=2024&then=2003-2012'
    expect(redirectFor(h)).toEqual(redirectFor(h))
  })
})

describe('redirectFor: no place, origin, odd input', () => {
  it('Statistics without a place -> the Indicators matrix', () => {
    expect(redirectFor('#dataset=erddap/dhw_5km&variable=CRW_SST')).toEqual({ url: I, exact: false, note: NOTE_NO_PLACE })
  })
  it('an empty, missing or hash-less input is the matrix and never throws', () => {
    for (const h of ['', '#', 'nonsense', '#%%%', undefined as unknown as string])
      expect(redirectFor(h).url).toBe(I)
  })
  it('honours another origin (a preview), with or without a trailing slash', () => {
    expect(redirectFor('#place=NMS:FKNMS', 'http://localhost:5181').url)
      .toBe('http://localhost:5181/indicators/#view=map&ind=erddap:dhw_5km:CRW_SST:mean&pi=NMS:FKNMS&place=NMS:FKNMS&grain=month&layer=grid:dhw_5km:CRW_SST')
    expect(redirectFor('', 'https://example.org/').url).toBe('https://example.org/indicators/')
    expect(OM_ORIGIN).toBe('https://oceanmetrics.io')
  })
  it('reads a whole URL as well as a hash', () => {
    expect(redirectFor('https://oceanmetrics.io/erddap-places/#place=NMS:CINMS&dataset=erddap/dhw_5km&variable=CRW_SST').url)
      .toBe(mapOf('NMS:CINMS', 'dhw_5km', 'CRW_SST'))
  })
})

describe('redirectFor: the examples of the app README and the permalinks the app writes', () => {
  it('the README\'s Then vs Now offline link (its data root dropped)', () => {
    expect(redirectFor('http://localhost:5179/#lens=then-now&place=NMS:TEST&data=/__then-now-fixture/').url)
      .toBe(`${I}#view=map&ind=erddap:dhw_5km:CRW_SST:mean&place=NMS:TEST&grain=month&layer=grid:dhw_5km:CRW_SST&pal=spectral_r&t2=1985-2005`)
  })
  it('the permalink of a run (encodeHash) round-trips to its Map link', () => {
    const h = encodeHash({ place: 'NMS:HIHWNMS', dataset: 'erddap/dhw_5km', variable: 'CRW_SST', from: '2026-05-28', to: '2026-06-26' })
    expect(decodeHash(h).place).toBe('NMS:HIHWNMS')
    expect(redirectFor(h, undefined, NOW)).toEqual({
      url: mapOf('NMS:HIHWNMS', 'dhw_5km', 'CRW_SST', 'mean', '2026-06'), exact: false, note: NOTE_WINDOW,
      alt: placeOf('NMS:HIHWNMS', 'dhw_5km', 'CRW_SST'),
    })
  })
  it('the hash a lens switch writes (lensHash) redirects for both lenses', () => {
    expect(redirectFor(lensHash('stats', { place: 'NMS:CINMS', variable: 'CRW_SST' })).url)
      .toBe(mapOf('NMS:CINMS', 'dhw_5km', 'CRW_SST'))
    expect(redirectFor(lensHash('then-now', { place: 'NMS:CINMS' })).exact).toBe(false)
  })
})
