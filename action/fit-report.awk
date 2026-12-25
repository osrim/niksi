# Prints a report of nik update in at most `limit` bytes. Run it with LC_ALL=C, so length() counts
# bytes. Outcomes and findings stay. The file list and the compare link of each skill stay while
# there is room, then the advice below its findings, then its diff. Upstream text never matches the
# lines below, because the report puts something in front of each of its lines.

function start(kind, last) {
  block = ++blocks
  kinds[block] = kind
  closing = last
}

{
  # The empty line after a block belongs to it.
  if (!closing && $0 != "") {
    block = 0
    if ($0 == "<details>") start("diff", "</details>")
    else if ($0 ~ /^```+text$/) start("list", substr($0, 1, length($0) - 4))
    else if ($0 ~ /^\[Compare on /) start("list", $0)
    else if ($0 ~ /^  - .* \[Learn more\]\(https:/) start("advice", $0)
  }
  lines[NR] = $0
  owner[NR] = block
  sizes[block] += length($0) + 1
  total += length($0) + 1
  if ($0 == closing) closing = ""
  # The empty line after the advice ends the list of findings, so it stays.
  if (kinds[block] == "advice") block = 0
}

function keep(kind, note, i) {
  for (i = 1; i <= blocks; i++) {
    if (kinds[i] != kind || sizes[i] - note > room) continue
    kept[i] = 1
    room -= sizes[i] - note
  }
}

END {
  note = "Diff left out: this page has no room for it.\n"
  end = " more lines do not fit on this page."

  room = limit - total
  for (i = 1; i <= blocks; i++) room += sizes[i] - (kinds[i] == "diff" ? length(note) + 1 : 0)
  keep("list", 0)
  keep("advice", 0)
  keep("diff", length(note) + 1)

  # Without room for the outcomes and findings alone, the page ends early and says how much is left.
  room = room < 0 ? limit - length(end) - 20 : limit
  for (n = 1; n <= NR; n++) {
    text = lines[n]
    if (owner[n] && !kept[owner[n]]) {
      if (kinds[owner[n]] != "diff" || noted[owner[n]]++) continue
      text = note
    }
    room -= length(text) + 1
    if (room >= 0) print text
    else if (text != "") left++
  }
  if (left) print "\n" left end
}
