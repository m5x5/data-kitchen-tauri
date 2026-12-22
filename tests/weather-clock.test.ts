import { describe, expect, it } from 'vitest'
import { findZones, offsetMinutes, offsetText, timeIn, zoneName } from '../src/features/clock/time'
import { forecastUrl, parseForecast, parsePlaces, sky } from '../src/features/weather/weather'

describe('weather', () => {
  it('asks for a rounded position and nothing else about the user', () => {
    const u = new URL(forecastUrl({ name: 'X', lat: 53.55073, lon: 9.99302 }, 'celsius'))
    expect(u.origin).toBe('https://api.open-meteo.com')
    expect([u.searchParams.get('latitude'), u.searchParams.get('longitude')]).toEqual(['53.55', '9.99'])
    expect(u.href).not.toContain('X')
  })
  it('starts the hours at the place’s current hour', () => {
    const time = Array.from({ length: 48 }, (_, i) => `2026-12-${21 + Math.floor(i / 24)}T${String(i % 24).padStart(2, '0')}:00`)
    const n = time.map((_, i) => i)
    const f = parseForecast({ current: { time: '2026-12-21T14:45', temperature_2m: 3, apparent_temperature: 1, weather_code: 61, wind_speed_10m: 9, relative_humidity_2m: 80, is_day: 1 }, hourly: { time, temperature_2m: n, precipitation_probability: n, weather_code: n }, daily: { time: ['2026-12-21'], weather_code: [3], temperature_2m_min: [1], temperature_2m_max: [4], precipitation_probability_max: [null] } })
    expect(f.hours[0]).toMatchObject({ time: '14:00', temp: 14 })
    expect(f.hours).toHaveLength(24)
    expect(f.days[0].rain).toBeNull()
    expect(() => parseForecast({ error: true })).toThrow()
  })
  it('names places and codes', () => {
    expect(parsePlaces({ results: [{ name: 'Berlin', admin1: 'Berlin', country: 'Germany', latitude: 1, longitude: 2 }, { name: 'x' }] })).toEqual([{ name: 'Berlin, Germany', lat: 1, lon: 2 }])
    expect(parsePlaces({})).toEqual([])
    expect([sky(61).sky, sky(1234).text]).toEqual(['rain', 'Unknown'])
  })
})

describe('clock', () => {
  const d = new Date('2026-12-21T12:00:30Z')
  it('knows offsets', () => {
    expect(['UTC', 'Asia/Kolkata', 'America/New_York', 'Europe/Berlin'].map((z) => offsetText(offsetMinutes(d, z)))).toEqual(['UTC', 'UTC+5:30', 'UTC−5', 'UTC+1'])
    expect(timeIn(d, 'Asia/Kolkata')).toBe('17:30')
  })
  it('finds zones by city', () => {
    expect(findZones('new york', ['America/New_York', 'Asia/Tokyo'])).toEqual(['America/New_York'])
    expect(findZones(' ')).toEqual([])
    expect(zoneName('America/New_York')).toBe('New York')
  })
})
