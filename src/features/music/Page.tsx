import { Music } from 'lucide-preact'
import { ArchivePage } from '../media/ArchivePage'
import genres from './data/genres.ttl?raw'
import agents from './data/agents.ttl?raw'
import { LocalMusic } from './LocalMusic'
import { Playlists } from './Playlists'

export default function MusicPage() {
  return (
    <ArchivePage
      group="music" kind="audio" title="Music" icon={<Music size={18} />} labels={['Genres', 'Artists', 'Albums and concerts']}
      searchScope="mediatype:(audio OR etree) AND -collection:(librivoxaudio OR podcasts)" searchHint="Search music" genres={genres} agents={agents}
      extra={[{ id: 'playlists', label: 'Playlists', render: () => <Playlists /> }, { id: 'local', label: 'On this Mac', render: () => <LocalMusic /> }]}
    />
  )
}
