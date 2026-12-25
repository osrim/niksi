# Prints a report of nik update in at most `limit` bytes. Run it with LC_ALL=C, so length() counts
# bytes. Outcomes and findings come first, then the file list and the compare link of each skill,
# then the advice below its findings, then its diff. Upstream text never matches the lines below,
# because the report puts something in front of each of its lines.

function start(kind, last) {
  block = ++blocks
  kinds[block] = kind
  closing = last
}

BEGIN { block = 0 }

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
  if ($0 == closing) closing = ""
  # The empty line after the advice ends the list of findings, so it stays.
  if (kinds[block] == "advice") block = 0
}

# Keeps the blocks of one kind that fit, in order. A kept diff gives back the room of its notice.
function keep(kind, notice, i) {
  for (i = 1; i <= blocks; i++) {
    if (kinds[i] != kind) continue
    if (sizes[i] - notice <= room) {
      kept[i] = 1
      room -= sizes[i] - notice
    } else left_out[kind]++
  }
}

END {
  notice = "Diff left out: this page has no room for it.\n"
  one_notice = " left out: this page has no room for them all.\n"
  end = " more lines do not fit on this page."
  digits = 20

  for (i = 1; i <= blocks; i++) if (kinds[i] == "diff") diffs++
  each = length(notice) + 1
  room = limit - sizes[0] - diffs * each

  # Notices that would push out an outcome or a finding give way to one notice for all diffs.
  if (room < 0) {
    each = 0
    room = limit - sizes[0] - length(one_notice) - digits
  }
  cut = room < 0
  keep("list", 0)
  keep("advice", 0)
  keep("diff", each)

  budget = limit
  if (!each && left_out["diff"]) {
    text = plural(left_out["diff"], "diff") one_notice
    print text
    budget -= length(text) + 1
  }
  if (cut) budget -= length(end) + digits
  for (n = 1; n <= NR; n++) {
    text = lines[n]
    if (owner[n] && !kept[owner[n]]) {
      if (!each || kinds[owner[n]] != "diff" || noted[owner[n]]++) continue
      text = notice
    }
    budget -= length(text) + 1
    if (budget >= 0) print text
    else if (text != "") unread++
  }
  if (unread) print "\n" unread end
}

function plural(count, word) {
  return count " " word (count == 1 ? "" : "s")
}
