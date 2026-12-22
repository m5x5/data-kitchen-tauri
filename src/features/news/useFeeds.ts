import { updateDoc, useDoc } from '../media/doc'
import type { FeedList } from '../media/model'
import { parseTurtle } from '../media/rdf'
import { parseFeedList } from './feeds'
import ttl from './data/feeds.ttl?raw'

let original: FeedList | null = null
export const originalFeeds = (): FeedList => (original ??= parseFeedList(parseTurtle, ttl))

/** The user's feed list, or the original one while nothing was changed. null while loading. */
export function useFeeds(): { list: FeedList | null; edited: boolean; save: (l: FeedList | null) => void } {
  const doc = useDoc()
  return { list: doc ? doc.feeds ?? originalFeeds() : null, edited: !!doc?.feeds, save: (l) => updateDoc(() => ({ feeds: l })) }
}
