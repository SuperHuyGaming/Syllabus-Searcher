"""Finds a professor's full name in their syllabus text.

The CS listings only give "Zhu, Z" or a bare "Gonzalez", so a student searching
"Ziwei" or "David" finds nothing. Syllabi usually spell the name out near the top
("Prof. David I. Gonzalez Samudio"), so we look for the listed surname there and
read the capitalized words around it.
"""

import re
import unicodedata

# Instructor details are near the top of a syllabus.
WINDOW = 6000

# Capitalized words that sit next to names in syllabi but aren't part of them.
STOP = {
    "prof", "professor", "dr", "doctor", "instructor", "instructors", "lecturer", "name", "email", "e-mail",
    "office", "hours", "phone", "contact", "teaching", "assistant", "assistants", "ta", "tas", "the", "and",
    "or", "of", "for", "with", "by", "to", "in", "on", "at", "course", "class", "section", "hall", "building",
    "room", "engineering", "research", "buchanan", "horizon", "fairfax", "arlington", "campus", "george",
    "mason", "university", "department", "computer", "science", "monday", "tuesday", "wednesday", "thursday",
    "friday", "saturday", "sunday", "mr", "ms", "mrs", "fall", "spring", "summer", "syllabus", "zoom", "online",
    "lab", "labs", "lecture", "via", "appointment", "location", "information", "web", "website", "page",
    "contents", "time", "times", "end", "start", "table", "schedule", "overview", "description", "meeting",
    "meetings", "days", "day", "date", "dates", "office-hours", "welcome", "about", "me", "is", "am",
    "mondays", "tuesdays", "wednesdays", "thursdays", "fridays", "saturdays", "sundays", "pronouns",
    "pronoun", "tentative", "backup", "cell", "mobile", "planetary", "sciences", "lecturer's", "she", "he",
    "her", "him", "they", "them", "hers", "his", "theirs", "office:", "tba", "tbd",
}

# Small words that belong to the surname after them: "Maria de la Cruz", "Jan van der Berg", "Mary Del Popolo".
PARTICLES = {"de", "del", "della", "da", "di", "la", "las", "los", "van", "von", "der", "den", "ter"}
SUFFIXES = {"jr", "sr", "ii", "iii", "iv", "phd", "ph.d", "md", "m.d", "ed.d", "esq"}
# Words after "Instructor:" that aren't a name: the next label of a blank template, or a job.
NOT_A_NAME = {"office", "hours", "email", "e-mail", "phone", "tel", "telephone", "tba", "tbd", "staff", "course", "class",
              "room", "location", "section", "name", "contact", "information", "info", "website", "zoom", "virtual",
              "professor", "prof", "associate", "assistant", "adjunct", "faculty", "instructor", "lecturer", "term",
              "varies", "various", "multiple", "preferred", "pronoun", "pronouns", "teaching", "student", "students",
              "career", "counseling", "professional", "program", "sections", "department", "school", "college", "credits", "time", "to"}

NAME_CHARS = "A-Za-zÀ-ÖØ-öø-ÿ'’\\-"
# What usually comes right after a full name: its email, contact labels, or a bracket.
NAME_END = re.compile(r"(e-?mail\b|\S+@|\(|<|\||office\b|phone\b|tel\b|ph\.?\D)", re.I)
LETTER = "A-Za-zÀ-ÖØ-öø-ÿ"


_NAME = rf"[A-ZÀ-ÖØ-Þ][{NAME_CHARS}]+"
_DOUBLE = r"(?:Mary|Jo|Sue|Anna)\s+(?:Ann|Anne|Beth|Ellen|Jane|Jo|Kay|Lee|Lou|Lynn|Sue)"  # "Mary Lou Smith"
_SMALL = r"(?:(?:[Dd]el?|[Dd]ella|[Dd]a|[Dd]i|la|La|las|los|[Vv]an|[Vv]on|der|den|ter)\s+)*"
INSTRUCTOR = re.compile(
    r"\b(?i:instructor|professor|lecturer|faculty)\s*:\s*(?:(?i:dr|prof|professor|mr|ms|mrs)\.?\s+)*"
    rf"((?:[A-Z]\.?\s*){{0,2}}(?:{_DOUBLE}(?=\s+(?:[A-Z]\.?\s+)?[A-Z][a-z])|{_NAME})(?:\s+[A-Z]\.?){{0,2}}\s+{_SMALL}{_NAME}|(?:[A-Z]\.\s*){{1,2}}{_SMALL}{_NAME})")


def last_first(name):
    """'Jan van der Berg' -> 'van der Berg, Jan'; 'Robert Smith Jr.' -> 'Smith, Robert'; 'Perry' -> 'Perry'."""
    words = name.split()
    while len(words) > 2 and words[-1].lower().strip(".,") in SUFFIXES:
        words.pop()
    at = next((i for i, w in enumerate(words) if 0 < i < len(words) - 1 and w.lower() in PARTICLES), len(words) - 1)
    return f"{' '.join(words[at:])}, {' '.join(words[:at])}" if at else words[0]


def instructor_in(text):
    """The person after "Instructor:" as "Last, First", or None."""
    match = INSTRUCTOR.search(text or "")
    words = match.group(1).split() if match else []
    while words and words[-1].lower().strip(".") in NOT_A_NAME:
        words.pop()  # "J. Smith Office", where the next label starts
    if len(words) < 2 or any(w.lower().strip(".") in NOT_A_NAME for w in words):
        return None
    return last_first(" ".join(words))


def plain(text):
    return "".join(c for c in unicodedata.normalize("NFD", text) if unicodedata.category(c) != "Mn").lower()


def fold(text):
    """Strips accents one character at a time, so positions in the result match `text`."""
    return "".join((plain(c) or c)[0] if c.strip() else c for c in text)


def is_name_word(word):
    """'David', 'I.', 'Sara-Lynn' yes; 'ENGR', 'Office', 'email' no."""
    bare = word.rstrip(".")
    if not bare or not bare[0].isupper() or plain(bare) in STOP:
        return False
    if len(bare) == 1:
        return True
    rest = re.sub(r"['’\-]", "", bare[1:])
    return (rest.islower() or ("-" in bare and not bare.isupper())
            or bool(re.fullmatch(r"(?:Mc|Mac|[OD]['’])[A-Z][a-zß-ÿ]+", bare)))  # "McKenzie", "D'Angelo"


def is_initial(word):
    return len(word.rstrip(".")) == 1


def split_listed(listed):
    """'Zhu, Z' -> ('Zhu', 'Z'); 'Gonzalez' -> ('Gonzalez', '')."""
    last, _, first = listed.partition(",")
    return last.strip(), first.strip()


def needs_full_name(listed):
    """True for names with no first name or only an initial."""
    last, first = split_listed(listed)
    return bool(last) and len(first.rstrip(".")) <= 1 and plain(last) not in {"all instructors", "all professors", "staff", "tba", "all"}


def _cut_email(token, first):
    """'Samudiodgonza10' (a name glued to its email by PDF extraction) -> 'Samudio'.
    GMU emails start with the first initial, so cut where the lowercase run restarts with it."""
    initial = plain(first[0])
    for i in range(len(token) - 1, 1, -1):
        if token[i] == initial and token[1:i].islower():
            return token[:i]
    return None


def _words_before(text, after="", limit=3):
    """The run of name-like words directly before the end of `text`, nearest last. `after` is the word that follows."""
    words = []
    rest = text
    while len(words) < limit:
        match = re.search(rf"([{LETTER}][{NAME_CHARS}]*\.?)\s*$", rest)
        word = match.group(1) if match else ""
        # "George" is a first name too, unless it is the university.
        george = word == "George" and plain(words[0] if words else after) != "mason"
        if not is_name_word(word) and not george:
            break
        words.insert(0, match.group(1))
        rest = rest[: match.start()]
    return words


def _second_surname(after, first, surname="", window=""):
    """A second surname right after the listed one ("Gonzalez Samudio"), or None.

    Any capitalized word can follow a name ("Lukyanenko Thursdays 2-3pm", "Sauer Planetary Lab",
    "R.G. Pronouns: she/her"), so a following word only counts when it is glued to the email
    address (how PDFs extract "Gonzalez Samudiodgonza10@gmu.edu"), when the name clearly ends
    right after it ("González Hernández Email: ..."), or when the two words appear together at
    least twice, as a real double surname does in a header and a signature."""
    match = re.match(rf"\s([{LETTER}][{NAME_CHARS}]*)(\S*)", after)
    if not match:
        return None
    token, tail = match.groups()
    glued = bool(tail and re.search(r"[\d@]", tail))
    if glued:
        token = _cut_email(token + re.match(r"[a-z]*", tail).group(0), first)
    elif tail and tail not in {",", ";", ":"}:
        return None
    if not (token and is_name_word(token) and not is_initial(token) and len(token) > 2):
        return None
    if glued:
        return token
    rest = after[match.end():].lstrip()
    if not tail and (not rest or NAME_END.match(rest)):
        return token
    pair = rf"(?<![{LETTER}]){re.escape(surname)}\s+{re.escape(token)}(?![{LETTER}])"
    return token if surname and len(re.findall(pair, window)) >= 2 else None


def full_name(listed, text):
    """Returns "Last, First" for a listed name like "Zhu, Z" or "Gonzalez", or None if the
    syllabus doesn't spell it out."""
    last, initial = split_listed(listed)
    if not last:
        return None
    window = text[:WINDOW]
    pattern = r"[\s\-]+".join(re.escape(fold(part)) for part in re.split(r"[\s\-]+", last))
    best = None

    # Match on an accent-free copy so "Gonzalez" finds "González", then read the original.
    for match in re.finditer(rf"(?<![{LETTER}])({pattern})(?![a-z])", fold(window), re.I):
        found = window[match.start(1): match.end(1)]
        if not found[0].isupper() and plain(found.split()[0]) not in PARTICLES:
            continue
        ahead = window[: match.start()]
        small = re.search(r"(?:(?<=\s)(?:de|del|della|da|di|la|las|los|van|von|der|den|ter)\s+)+$", ahead)
        if small:  # listed as "Berg", spelled "Jan van der Berg"
            found, ahead = small.group(0) + found, ahead[: small.start()]
        before = _words_before(ahead, found)
        given = [w.rstrip(".") for w in before if not is_initial(w)]
        if not given:
            continue
        first = given[0]
        if initial and plain(first[0]) != plain(initial[0]):
            if plain(before[0][0]) != plain(initial[0]):
                continue
            first = " ".join(before[: before.index(next(w for w in before if not is_initial(w))) + 1])  # "J. Robert"

        surname = found
        # Only a bare listing ("Gonzalez") can pick up a second surname; with an initial,
        # the listing already has the whole surname.
        if not initial and " " not in last:
            extra = _second_surname(window[match.end():], first, found, window)
            if extra:
                surname = f"{surname} {extra}"

        start = len(ahead) - sum(len(w) + 1 for w in before)
        titled = re.search(r"(prof\.?|professor|dr\.?|instructor:?|lecturer:?)\s*$", window[max(0, start - 20): start], re.I)
        candidate = (1 if titled else 0, -match.start(), f"{surname}, {first}")
        if best is None or candidate > best:
            best = candidate

    return best[2] if best else None
