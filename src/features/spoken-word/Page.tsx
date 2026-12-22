import { Mic } from 'lucide-preact'
import { ArchivePage } from '../media/ArchivePage'
import genres from './data/genres.ttl?raw'
import agents from './data/agents.ttl?raw'

export default function SpokenWordPage() {
  return (
    <ArchivePage
      group="spoken-word" kind="audio" title="Spoken word" icon={<Mic size={18} />} labels={['Subjects', 'Speakers', 'Recordings']}
      searchScope="mediatype:audio AND collection:(librivoxaudio OR audio_bookspoetry OR naropa OR radioprograms)" searchHint="Search readings, talks, audiobooks" genres={genres} agents={agents}
    />
  )
}
