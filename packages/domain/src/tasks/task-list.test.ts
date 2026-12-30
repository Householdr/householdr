import { describe, expect, it } from 'vitest';
import { readTaskList, repeatFrom, repeatValue, taskList } from './task-list';

// Reading a list of tasks someone pasted or chose as a file (ADR-0051 §2, §3, §6; TEST-1). Lists in the
// shapes that spreadsheets, notes and other apps write, with invented tasks (TEST-8).

/** The tasks of a list, each without what it doesn't give, or the error. */
const read = (text: string) => {
  const result = readTaskList(text);
  if (!result.ok) return result.error;
  return result.tasks.map(({ name, area, repeat, minutes, problem }) => ({
    name,
    ...(area !== undefined && { area }),
    ...(repeat && { repeat: 'read' in repeat ? repeatValue(repeat.read) : repeat }),
    ...(minutes && { minutes: 'read' in minutes ? minutes.read : minutes }),
    ...(problem && { problem }),
  }));
};
const names = (text: string) => {
  const tasks = read(text);
  return typeof tasks === 'string' ? tasks : tasks.map(({ name }) => name);
};
const leftOut = (text: string) => {
  const result = readTaskList(text);
  return result.ok ? result.leftOut : result.error;
};

describe('a list of names (ADR-0051 §2)', () => {
  it('has a task on each line, whatever its line ends', () => {
    for (const end of ['\n', '\r\n', '\r']) {
      expect(read(['Stofzuigen', 'Dweilen', ''].join(end))).toEqual([
        { name: 'Stofzuigen' },
        { name: 'Dweilen' },
      ]);
    }
  });

  it('leaves out empty lines, and the marks a note puts in front', () => {
    const list =
      '\n- Vacuum\n\n  • Mop\n1. Dishes\n2) Ironing\n[ ] Windows\n- [x] Oven\n•\tFridge\n \t\n';
    expect(names(list)).toEqual([
      'Vacuum',
      'Mop',
      'Dishes',
      'Ironing',
      'Windows',
      'Oven',
      'Fridge',
    ]);
  });

  it('keeps a name that only looks like a mark or a column', () => {
    const list = '3 plants to water\nKitchen: sink, stove\nHall; stairs, landing\n-20 freezer';
    expect(names(list)).toEqual(list.split('\n'));
  });

  it('keeps a line with a comma whole, also when every line has one', () => {
    expect(names('Clean sink, stove\nVacuum hall, stairs')).toEqual([
      'Clean sink, stove',
      'Vacuum hall, stairs',
    ]);
  });

  it('takes names that stand further in', () => {
    expect(names('Kitchen\n\tSink\n\tStove')).toEqual(['Kitchen', 'Sink', 'Stove']);
  });

  it('says a single heading isn’t a task', () => {
    expect(names('Taken\nStofzuigen, boven')).toEqual(['Stofzuigen, boven']);
  });
});

describe('a list with columns (ADR-0051 §2)', () => {
  it('reads what Excel saves here, with semicolons and a decimal comma', () => {
    const list =
      'Taak;Hoe vaak;Duur;Categorie\r\nStofzuigen;elke week;20 min;Woonkamer\r\nOven;om de 3 maanden;1,5 uur;\r\n';
    expect(read(list)).toEqual([
      { name: 'Stofzuigen', area: 'Woonkamer', repeat: 'weekly', minutes: 20 },
      { name: 'Oven', repeat: 'tri-monthly', minutes: 90 },
    ]);
  });

  it('reads cells that were copied, with tabs, with and without a header', () => {
    const rows = 'Vacuum\t20\tweekly\nFridge\t30\tmonthly';
    const expected = [
      { name: 'Vacuum', repeat: 'weekly', minutes: 20 },
      { name: 'Fridge', repeat: 'monthly', minutes: 30 },
    ];
    expect(read(rows)).toEqual(expected);
    expect(read(`Chore\tMinutes\tHow often\n${rows}`)).toEqual(expected);
  });

  it('reads commas and quotes, with a comma, a quote and a line break in them', () => {
    const list =
      'task,minutes\n"Kitchen: sink, stove",15\n"The ""good"" plates",5\n"Beds\nupstairs",10';
    expect(read(list)).toEqual([
      { name: 'Kitchen: sink, stove', minutes: 15 },
      { name: 'The "good" plates', minutes: 5 },
      { name: 'Beds upstairs', minutes: 10 },
    ]);
  });

  it('keeps quotes that aren’t around a whole cell, or never close', () => {
    expect(read('task;minutes\n"Big" clean;60\n"Attic;30\nCellar;20')).toEqual([
      { name: '"Big" clean', minutes: 60 },
      { name: '"Attic', minutes: 30 },
      { name: 'Cellar', minutes: 20 },
    ]);
  });

  it('separates by a comma without a header once that gives how often or minutes', () => {
    expect(read('Vacuum, weekly\nWindows, every 10 days')).toEqual([
      { name: 'Vacuum', repeat: 'weekly' },
      { name: 'Windows', repeat: '10 days' },
    ]);
  });

  it('finds the columns by their heading, in any order and case', () => {
    expect(read('ROOM;Duur (min);frequentie;TAAK\nBad;10;dagelijks;Douche')).toEqual([
      { name: 'Douche', area: 'Bad', repeat: 'daily', minutes: 10 },
    ]);
    // Without a word for the name, the first heading we don't know is the task's.
    expect(read('Omschrijving;Frequentie;Minuten\nDweilen;wekelijks;15')).toEqual([
      { name: 'Dweilen', repeat: 'weekly', minutes: 15 },
    ]);
  });

  it('takes a bare number as hours under a heading that says so', () => {
    expect(read('Taak;Duur (uur)\nZolder;2\nTuin;0,5\nRamen;45 min')).toEqual([
      { name: 'Zolder', minutes: 120 },
      { name: 'Tuin', minutes: 30 },
      { name: 'Ramen', minutes: 45 },
    ]);
  });

  it('finds the columns by their heading in French, and takes hours for how long under one of time', () => {
    expect(read('Tâche;Fréquence;Durée (min);Pièce\nLessive;chaque semaine;20;Cave')).toEqual([
      { name: 'Lessive', area: 'Cave', repeat: 'weekly', minutes: 20 },
    ]);
    expect(read('Nom;Temps (heures);Où\nGrenier;2;Étage')).toEqual([
      { name: 'Grenier', area: 'Étage', minutes: 120 },
    ]);
    // A time of day, not how long it takes.
    expect(leftOut('Tâche;Heure\nCuisiner;19h')).toEqual({ headings: ['Heure'], others: 0 });
    expect(read('Cuisiner, 19h, tous les jours\nLitière, 5 mn')).toEqual([
      { name: 'Cuisiner, 19h', repeat: 'daily' },
      { name: 'Litière', minutes: 5 },
    ]);
  });

  it('names the columns it leaves out, or counts them without a header', () => {
    expect(leftOut('Task;Who;Minutes;Notes;Points\nMop;Alex;10;;3')).toEqual({
      headings: ['Who', 'Points'],
      others: 0,
    });
    expect(leftOut('Mop\tAlex\t10\nVacuum\tRobin\t20')).toEqual({ headings: [], others: 1 });
    expect(leftOut('Mop\nVacuum')).toEqual({ headings: [], others: 0 });
    // One without a heading, under a header.
    expect(leftOut('Task;Who;;Minutes\nMop;Alex;x;10')).toEqual({ headings: ['Who'], others: 1 });
  });

  it('keeps a decimal comma together without a header', () => {
    expect(read('Ramen, 1,5 uur\nDweilen, 20 min')).toEqual([
      { name: 'Ramen', minutes: 90 },
      { name: 'Dweilen', minutes: 20 },
    ]);
    expect(read('Zolder 1,5 uur\nTuin 2,5 uur')).toEqual([
      { name: 'Zolder 1,5 uur' },
      { name: 'Tuin 2,5 uur' },
    ]);
  });

  it('marks a line with more in it than its header, as what it says moved (§3)', () => {
    expect(read('taak,duur\nRamen,1,5 uur\nBoven, hal,20\nZolder,"1,5 uur"\nTuin,10,,')).toEqual([
      { name: 'Ramen', minutes: 1, problem: 'more-cells' },
      { name: 'Boven', minutes: { said: 'hal' }, problem: 'more-cells' },
      { name: 'Zolder', minutes: 90 },
      { name: 'Tuin', minutes: 10 },
    ]);
  });

  it('looks at the first 50 columns, and says there are more', () => {
    const wide = `Task${';'.repeat(60)}Minutes\nMop${';'.repeat(60)}10`;
    expect(read(wide)).toEqual([{ name: 'Mop' }]);
    expect(leftOut(wide)).toEqual({ headings: [], others: 1 });
  });

  it('doesn’t take a column of times of day for minutes, unless its heading says so', () => {
    for (const [early, late] of [
      ['19h', '7h30'],
      ['19u', '6u'],
      ['19:00', '6:00'],
    ] as const) {
      expect(read(`Cook\t${early}\nMop\t${late}`)).toEqual([{ name: 'Cook' }, { name: 'Mop' }]);
      expect(leftOut(`Cook\t${early}\nMop\t${late}`)).toEqual({ headings: [], others: 1 });
    }
    // One shorter amount, and it is how long each takes.
    expect(read('Paint the hall\t8h\nMop\t20')).toEqual([
      { name: 'Paint the hall', minutes: 480 },
      { name: 'Mop', minutes: 20 },
    ]);
    expect(read('Task\tMinutes\nPaint the hall\t8h')).toEqual([
      { name: 'Paint the hall', minutes: 480 },
    ]);
  });

  it('takes only what it can read out of a line without a header, and leaves the rest whole', () => {
    const cat = { name: 'Feed the cat', repeat: 'daily', minutes: 5 };
    expect(
      read('Kitchen: sink, stove\nWindows, inside and out\nFeed the cat, daily, 5 min'),
    ).toEqual([{ name: 'Kitchen: sink, stove' }, { name: 'Windows, inside and out' }, cat]);
    // In any place after the first, and with either separator.
    expect(
      read('Feed the cat, inside, 5 min, daily; weekly\nFeed the cat; daily;; 5 min;'),
    ).toEqual([{ ...cat, name: 'Feed the cat, inside; weekly' }, cat]);
    expect(read('"Beds, upstairs",10,weekly\nMop, when needed')).toEqual([
      { name: 'Beds, upstairs', repeat: 'weekly', minutes: 10 },
      { name: 'Mop, when needed' },
    ]);
    // Times of day aren't how long it takes, nor part of anything else.
    expect(read('Table, 19u\nCat, 5 min')).toEqual([
      { name: 'Table, 19u' },
      { name: 'Cat', minutes: 5 },
    ]);
    expect(read('Cook, 19h, daily\nTable, 18:30')).toEqual([
      { name: 'Cook, 19h', repeat: 'daily' },
      { name: 'Table, 18:30' },
    ]);
  });

  // The words of one language change nothing about a list in another.
  it('leaves first names and words that French also has as they are', () => {
    expect(
      read('Stofzuigen, Sem\nAfwas, An, 10 min\nKoken, onze week\nRamen, Ans; elke week'),
    ).toEqual([
      { name: 'Stofzuigen, Sem' },
      { name: 'Afwas, An', minutes: 10 },
      { name: 'Koken, onze week' },
      { name: 'Ramen, Ans', repeat: 'weekly' },
    ]);
    const cells = 'Stofzuigen\tSem\nAfwas\tAn\nRamen\tKim';
    expect(read(cells)).toEqual([{ name: 'Stofzuigen' }, { name: 'Afwas' }, { name: 'Ramen' }]);
    expect(leftOut(cells)).toEqual({ headings: [], others: 1 });
    expect(names('Corvee\nAfwas')).toEqual(['Corvee', 'Afwas']);
    const columns = 'Task;Pieces;Room;Repetition\nMop;3;Hall;daily';
    expect(read(columns)).toEqual([{ name: 'Mop', area: 'Hall' }]);
    expect(leftOut(columns)).toEqual({ headings: ['Pieces', 'Repetition'], others: 0 });
  });

  it.each([
    [
      'Task; How often; Minutes; Area\nVacuum; weekly; 20; Living room\nClean the oven; every 10 weeks; 45; Kitchen',
      ['Vacuum', 'Living room', 'Clean the oven', 'Kitchen'],
    ],
    [
      'Taak; Hoe vaak; Minuten; Categorie\nStofzuigen; elke week; 20; Woonkamer\nOven schoonmaken; om de 10 weken; 45; Keuken',
      ['Stofzuigen', 'Woonkamer', 'Oven schoonmaken', 'Keuken'],
    ],
  ])('reads the example of the page in English and Dutch', (list, [first, its, second, other]) => {
    expect(read(list)).toEqual([
      { name: first, area: its, repeat: 'weekly', minutes: 20 },
      { name: second, area: other, repeat: '10 weeks', minutes: 45 },
    ]);
  });

  it('says what it can’t read in copied cells where others can be read (§3)', () => {
    expect(read('Cat\tdaily\t5 min\nWindows\twhen needed\t\nMop\tweekly\tlong')).toEqual([
      { name: 'Cat', repeat: 'daily', minutes: 5 },
      { name: 'Windows', repeat: { said: 'when needed' } },
      { name: 'Mop', repeat: 'weekly', minutes: { said: 'long' } },
    ]);
    // The column in which the most can be read counts.
    expect(read('Mop\tweekly\t20\nOven\tmonthly\t30\nCook\t10\t40')).toEqual([
      { name: 'Mop', repeat: 'weekly', minutes: 20 },
      { name: 'Oven', repeat: 'monthly', minutes: 30 },
      { name: 'Cook', repeat: { said: '10' }, minutes: 40 },
    ]);
  });

  it('keeps a column of numbers in front apart from the names', () => {
    expect(read('Nr.\tTask\tMinutes\n1.\tMop\t10\n2.\tVacuum\t20')).toEqual([
      { name: 'Mop', minutes: 10 },
      { name: 'Vacuum', minutes: 20 },
    ]);
  });

  it('reads the file of another app by the same words', () => {
    const list =
      'TYPE,CONTENT,PRIORITY,DATE,DURATION,DURATION_UNIT\ntask,Water plants,1,every 2 weeks,15,minute';
    expect(read(list)).toEqual([{ name: 'Water plants', repeat: 'biweekly', minutes: 15 }]);
  });
});

describe('how often (ADR-0051 §2)', () => {
  const repeat = (said: string) => {
    const [task] = read(`Task\tHow often\nMop\t${said}`);
    return typeof task === 'object' ? task.repeat : task;
  };

  it.each([
    ['daily', 'daily'],
    ['Every day', 'daily'],
    ['elke dag', 'daily'],
    ['1x per dag', 'daily'],
    ['Weekly.', 'weekly'],
    ['once a week', 'weekly'],
    ['1x/week', 'weekly'],
    ['1 per week', 'weekly'],
    ['iedere week', 'weekly'],
    ['every 7 days', 'weekly'],
    ['every other week', 'biweekly'],
    ['om de week', 'biweekly'],
    ['om de twee weken', 'biweekly'],
    ['1 keer per 2 weken', 'biweekly'],
    ['fortnightly', 'biweekly'],
    ['maandelijks', 'monthly'],
    ['eens per maand', 'monthly'],
    ['every three months', 'tri-monthly'],
    ['elk kwartaal', 'tri-monthly'],
    ['jaarlijks', 'yearly'],
    ['één keer per jaar', 'yearly'],
    ['every 10 days', '10 days'],
    ['om de dag', '2 days'],
    ['om de 6 weken', '6 weeks'],
    ['eens in de 6 weken', '6 weeks'],
    ['halfjaarlijks', '6 months'],
    ['quotidien', 'daily'],
    ['Chaque jour', 'daily'],
    ['tous les jours', 'daily'],
    ['hebdomadaire', 'weekly'],
    ['toutes les semaines', 'weekly'],
    ['1 fois par semaine', 'weekly'],
    ['1x/sem.', 'weekly'],
    ['1 par semaine', 'weekly'],
    ['une fois la semaine', 'weekly'],
    ['tous les huit jours', 'weekly'],
    ['une semaine sur deux', 'biweekly'],
    ['toutes les 2 semaines', 'biweekly'],
    ['tous les 15 jours', 'biweekly'],
    ['une fois tous les quinze jours', 'biweekly'],
    ['par quinzaine', 'biweekly'],
    ['mensuel', 'monthly'],
    ['une fois par mois', 'monthly'],
    ['un mois sur trois', 'tri-monthly'],
    ['chaque trimestre', 'tri-monthly'],
    ['une fois l’an', 'yearly'],
    ['chaque année', 'yearly'],
    ['un jour sur 2', '2 days'],
    ['tous les 10 jours', '10 days'],
    ['tous les douze mois', 'yearly'],
    ['chaque semestre', '6 months'],
    ['every 15 days', '15 days'],
    ['par an', 'yearly'],
    ['1 an', 'yearly'],
    ['toutes les deux sem.', 'biweekly'],
    ['tous les onze jours', '11 days'],
  ])('reads “%s”', (said, expected) => {
    expect(repeat(said)).toBe(expected);
  });

  it.each([
    'when needed',
    'every Monday',
    'elke maandag',
    '2x per week',
    'twice a week',
    'every 2 years',
    'every 0 days',
    'every 999 weeks',
    '5 January',
    '2027-01-05',
    '3',
    'au besoin',
    'si nécessaire',
    'chaque lundi',
    '2 fois par semaine',
    'une fois',
    '1 fois',
    'bimensuel',
    'bimestriel',
    'bihebdomadaire',
    'biannuel',
    'le mois',
    'un jour sur cent',
    'Sem',
    'An',
    'Ans',
    'onze week',
    'sept days',
  ])('doesn’t guess what “%s” means', (said) => {
    expect(repeat(said)).toEqual({ said });
  });
});

describe('minutes (ADR-0051 §2)', () => {
  const minutes = (said: string) => {
    const [task] = read(`Task\tMinutes\nMop\t${said}`);
    return typeof task === 'object' ? task.minutes : task;
  };

  it.each([
    ['20', 20],
    ['20 min.', 20],
    ['20min', 20],
    ['20 minuten', 20],
    ['1 hour', 60],
    ['1,5 uur', 90],
    ['1.5 h', 90],
    ['2u', 120],
    ['1:30', 90],
    ['00:20:00', 20],
    ['1 h 30', 90],
    ['1h30', 90],
    ['1u05', 65],
    ['1 uur en 15 minuten', 75],
    ['1 hour and 30 minutes', 90],
    ['half uur', 30],
    ['een kwartier', 15],
    ['anderhalf uur', 90],
    ['1,25 uur', 75],
    ['0.5 h', 30],
    ['1440', 1440],
    ['20 mn', 20],
    ['1,5 heure', 90],
    ['2 heures', 120],
    ['1 heure et 15 minutes', 75],
    ['1 h 30 mn', 90],
    ['Une demi-heure', 30],
    ['1/2 heure', 30],
    ['quart d’heure', 15],
    ["trois quarts d'heure", 45],
    ['une heure', 60],
    ['une heure et demie', 90],
    ['1h et demi', 90],
    ['1 heure et quart', 75],
    ['deux heures', 120],
  ])('reads “%s”', (said, expected) => {
    expect(minutes(said)).toBe(expected);
  });

  it.each([
    '10-15 min',
    '0',
    '1441',
    '25 hours',
    '-5',
    '~20',
    'long',
    '1e3',
    '20:00',
    '5 days',
    '1.30 uur',
    '1,30 uur',
    '1,5',
    '0,5',
    '2.5 min',
    'environ 20',
    '1,30 heure',
    '1/2 h',
  ])('doesn’t guess what “%s” means', (said) => {
    expect(minutes(said)).toEqual({ said });
  });
});

describe('what a stranger may have written (ADR-0051 §6)', () => {
  it('has only plain text: a formula and HTML are strange names', () => {
    const list =
      '=HYPERLINK("https://example.org","Click")\n<b onclick=alert(1)>Mop</b>\n@SUM(1+1)';
    expect(names(list)).toEqual(list.split('\n'));
  });

  it('takes out what nobody sees, and keeps emoji and other scripts', () => {
    const list =
      '\ufeffMop\u202e the\u200b hall\u0007\n\u200fלשטוף כלים\u200e\n👩‍👧 homework\nSoft\u00adener\nWash\u00a0 up';
    expect(names(list)).toEqual([
      'Mop the hall',
      'לשטוף כלים',
      '👩‍👧 homework',
      'Softener',
      'Wash up',
    ]);
  });

  it('takes a name that doesn’t show for none, and keeps characters whole', () => {
    for (const name of ['\u200d', '\u3164', '\u2063', '\u{e0041}', '\u2800']) {
      expect(read(`Task;Minutes\n${name};10`)).toEqual([
        { name: '', minutes: 10, problem: 'no-name' },
      ]);
    }
    expect(read(`Task\tMinutes\nMop\t${'x'.repeat(99)}🧹`)).toEqual([
      { name: 'Mop', minutes: { said: 'x'.repeat(99) } },
    ]);
  });

  it('says why a line can’t be added', () => {
    const long = 'a'.repeat(taskList.name + 1);
    const list = `Task;Area;Minutes\n;Kitchen;10\n${long};;5\nMop;${'b'.repeat(taskList.area + 1)};5`;
    const tasks = read(list);
    expect(tasks).toMatchObject([
      { name: '', problem: 'no-name' },
      { name: long, problem: 'long-name' },
      { name: 'Mop', problem: 'long-area' },
    ]);
  });

  it('shows at most 100 characters of what it can’t read', () => {
    expect(read(`Task\tMinutes\nMop\t${'x'.repeat(5000)}`)).toEqual([
      { name: 'Mop', minutes: { said: 'x'.repeat(100) } },
    ]);
  });

  it('takes 100 tasks, not counting a header, and no more', () => {
    const lines = (count: number) =>
      Array.from({ length: count }, (_, i) => `Task ${String(i)}`).join('\n');
    expect(names(lines(100))).toHaveLength(100);
    expect(names(`Task\n${lines(100)}`)).toHaveLength(100);
    expect(names(lines(101))).toBe('too-many');
    expect(names(`Task\n${lines(101)}`)).toBe('too-many');
    // Cells of several lines are still one task.
    const rows = Array.from({ length: 60 }, (_, i) => `"Task ${String(i)}\nhall",10`).join('\n');
    expect(names(rows)).toHaveLength(60);
  });

  it('refuses a list without a task, one that is too long, and what isn’t text', () => {
    for (const empty of ['', ' \n\t\n', 'Task;Minutes', ';;\n;;'])
      expect(names(empty)).toBe('empty');
    expect(names('a'.repeat(taskList.bytes + 1))).toBe('too-large');
    expect(names('PK\u0003\u0004\0\0')).toBe('unreadable');
  });
});

describe('repeatFrom (ADR-0051 §1)', () => {
  it('gives back what repeatValue wrote, and nothing else', () => {
    for (const repeat of ['tri-monthly', { count: 10, unit: 'days' }] as const) {
      expect(repeatFrom(repeatValue(repeat))).toEqual(repeat);
    }
    for (const other of ['', 'hourly', '0 days', '53 weeks', '10 years', '1.5 days']) {
      expect(repeatFrom(other)).toBeUndefined();
    }
  });
});
