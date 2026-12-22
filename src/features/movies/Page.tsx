import { Clapperboard } from 'lucide-preact'
import { ArchivePage } from '../media/ArchivePage'
import genres from './data/genres.ttl?raw'
import agents from './data/agents.ttl?raw'

export default function MoviesPage() {
  return (
    <ArchivePage
      group="movies" kind="video" title="Movies" icon={<Clapperboard size={18} />} labels={['Film types', 'Collections', 'Films']}
      searchScope="mediatype:movies" searchHint="Search films" genres={genres} agents={agents}
    />
  )
}
