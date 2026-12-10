import type { SupplierCategoryId } from "./types.js";

export interface ClassifyOfferInput {
  readonly name: string;
  readonly categoryHint?: string;
  readonly sheetName?: string;
}

// Важно: в JS RegExp `\w` и `\b` НЕ работают с кириллицей, поэтому для русских корней
// используем явные суффиксы `[а-яё]*` и границы `(?:^|[^а-яёa-z0-9])` / `(?:$|[^а-яёa-z0-9])`.

// 1. Жёсткий отсев: уценка/ремонт, расходники, ЗИП, аксессуары, телефоны, планшеты, сети, бытовая техника, услуги.
const CONDITION_EXCLUDE_RE =
  /(?:^|[\s(,;/-])(?:уц\.|уценк[а-яё]*|уценен[а-яё]*|уценён[а-яё]*|из\s+ремонта|мятая|б\/у|поврежден[а-яё]*|повреждён[а-яё]*|некомплект[а-яё]*|дефект[а-яё]*|витринн[а-яё]*|refurbished|used)(?:[\s).,;/-]|$)/i;

const CONSUMABLES_NAME_RE =
  /(?:картридж|тонер|чернил|фотобарабан|драм[\s-]?картридж|drum\s+unit|девелопер|риббон|термоэтикетк|этикетк|лента\s+для|чип\s+для|печатающ[а-яё]*\s+головк|снпч|бункер\s+отработ|ролик\s+(?:захвата|подачи|отделения|переноса)|резинк[аи]\s+ролика|комплект\s+роликов|сепаратор\b|бушинг[а-яё]*|термопленк|термоплёнк|фьюзер|печка\s+для|ремкомплект|бумага\s+(?:а4|а3|фото|офисн|термо)|лоток\s+для\s+бумаги|туба\s+с\s+тонером|контейнер\s+для\s+отработ|активатор\s+датчика|датчик\s+бумаги|блок\s+проявки|комплект\s+проявки|узел\s+(?:проявки|термозакрепл|подачи|переноса)|блок\s+ленты\s+переноса|плата\s+форматтера|тормозн[а-яё]*\s+площадк|шестерн[яи]\s|для\s+принтер[а-яё]*|для\s+мфу)/i;

const CONSUMABLES_HINT_RE =
  /(?:^|[\s/|,_-])(?:картридж[а-яё]*|тонер[а-яё]*|чернил[а-яё]*|фотобарабан[а-яё]*|бумага|зип\s+для\s+оргтехник)(?:$|[\s/|,_-])/i;

const ACCESSORY_EXCLUDE_RE =
  /(?:^|[\s(/-])(?:сумк[аиу]|рюкзак|чехол|чехл|кейс\s+для|bag\s+for|laptop\s+bag|briefcase|backpack|\bsleeve\b|security\s+lock|кодовый\s+замок|защитн[а-яё]*\s+(?:стекл|пленк|плёнк)|кронштейн|настенн[а-яё]*\s+креплени|креплени[ея]\s+(?:настенн|потолочн|для)|креп[её]ж|bracket\b|подставка[\s-]?держатель|держател[ья]\s|phone\s+(?:desktop\s+)?stand|desktop\s+stand|all[\s-]?in[\s-]?one\s+stand|rack\s+.*\s+stand|кабел[ья]|cable\b|шнур\s|переходник|удлинител|сетевой\s+фильтр|патч[\s-]?корд|патч[\s-]?панел|разветвител|док[\s-]?станц|charging\s+homebase|scan\s+handle|usb[\s-]?хаб|usb[\s-]?при[её]мник|концентратор\s+usb|зарядн[а-яё]*\s+устройств|laptop\s+charger|power\s+adapter|ac\s+adapter|usbc?\s+to\s+rj45|адаптер\s+pwr|power\s?bank|повербанк|батарейк|аккумулятор\s+для\s+ноутбук|батарея\s+для\s+ноутбук|адаптер\s+питания\s+для\s+ноутбук|блок\s+питания\s+для\s+ноутбук|дисплей\s+для\s+ноутбук|корпус\s+для\s+ноутбук|коврик\s+для|mouse\s*pad|подставк[аиу]\s+для\s+(?:ноутбук|монитор|телефон|планшет)|стилус|наклейк|салфетк|спрей\s+для|notebook\s+clean|чистящ[а-яё]*\s+средств|презентер|приемн[а-яё]*\s+карт[аы]|приёмн[а-яё]*\s+карт[аы])/i;

const NON_TARGET_HARDWARE_EXCLUDE_RE =
  /(?:смартфон|мобильн[а-яё]*\s+телефон|сотов[а-яё]*\s+телефон|ip[\s-]?телефон|телефон\s+проводн|планшет[а-яё]*(?:[^а-яё]|$)|ipad\b|смарт[\s-]?час|умные\s+часы|фитнес[\s-]?браслет|наушник|гарнитур|garnitura|колонк[аи](?:[^а-яё]|$)|акустическ[а-яё]*\s+систем|аудиопроцессор|саундбар|микрофон|веб[\s-]?камер|видеокамер|камера\s+видеонаблюден|ip[\s-]?камер|видеорегистратор|домофон|телевизор|smart\s*tv|проектор|экран\s+проекцион|экран\s+на\s+штативе|кондиционер|сплит[\s-]?систем|холодильник|морозильн|стиральн|посудомо|пылесос|микроволнов|мультиварк|чайник|кофевар|кофемашин|утюг|обогревател|вентилятор\s+напольн|увлажнител|очистител[а-яё]*\s+воздуха|кресл[оа](?:[^а-яё]|$)|стол\s+(?:игров|компьютерн|офисн)|клавиатур|\bkeyboard\b|мыш[ьк][аи]?(?:[^а-яё]|$)|optical\s+mouse|wireless\s+mouse|\bmouse\b|джойстик|геймпад|руль\s+игров|сканер\s+штрих|терминал\s+сбора\s+данных|принтер\s+(?:этикеток|чеков|штрих|браслет|карт)|термопринтер|чеков[а-яё]*\s+принтер|3d[\s-]?принтер|принтер\s+3d|кассов[а-яё]*\s+аппарат|детектор\s+валют|счетчик\s+банкнот|счётчик\s+банкнот|ламинатор|шредер|переплетчик|переплётчик|уничтожитель\s+бумаг|источник\s+бесперебойного|(?:^|[^а-яё])ибп(?:$|[^а-яё])|\bups\b|стабилизатор\s+напряж|коммутатор|маршрутизатор|роутер|точка\s+доступа|свитч(?:[^а-яё]|$)|\bswitch\b|\brouter\b|access\s+point|модем|антенн[аы]|шкаф\s+телекоммуникац|серверн[а-яё]*\s+шкаф|стойка\s+19|трансивер|\bsfp\+?\b|медиаконвертер|poe[\s-]?инжектор|флеш[\s-]?накопител|usb[\s-]?флеш|usb\s+flash|карта\s+памяти|microsd|sdxc|sdhc|внешн[а-яё]*\s+(?:жесткий|жёсткий|ssd|hdd|накопител)|сетевое\s+хранилище|\bnas\b|оптический\s+привод|dvd[\s-]?rw|программное\s+обеспечение|лицензи[яи](?:[^а-яё]|$)|подписк[аи](?:[^а-яё]|$)|антивирус|услуг[аи](?:[^а-яё]|$)|сервисн[а-яё]*\s+пакет|расширен[а-яё]*\s+гаранти|care\s*pack)/i;

// Обычный настольный монитор (но не «Компьютер с монитором»).
const STANDALONE_MONITOR_NAME_RE =
  /(?:^\s*(?:[a-z0-9-]+\s+)?(?:монитор|жк[\s-]?монитор|игровой\s+монитор|monitor)(?:[^а-яёa-z]|$)|монитор\s+жидкокристаллическ)/i;
const MONITOR_CATEGORY_RE = /(?:^|[\s/|,_-])монитор(?:ы|ов)?(?:$|[\s/|,_-])/i;

// 2. Позитивные правила для ровно 6 категорий руководителя.
const PANEL_NAME_RE =
  /(?:интерактивн[а-яё]*\s+(?:панел|диспле|доск)|сенсорн[а-яё]*\s+панел|interactive\s+flat\s+panel|\bifp\b|информационн[а-яё]*\s+панел|рекламн[а-яё]*\s+панел|дисплейн[а-яё]*\s+панел|digital\s+signage|\blfd\b|видеостен|commercial\s+display|профессиональн[а-яё]*\s+(?:панел|диспле)|all[\s-]?in[\s-]?one\s+led\s+диспле|led\s+экран)/i;
const PANEL_EXCLUDE_RE =
  /(?:патч[\s-]?панел|лицев[а-яё]*\s+панел|передн[а-яё]*\s+панел|солнечн[а-яё]*\s+панел|панель\s+управлени|стойка\s+для\s+панел|мобильн[а-яё]*\s+стойк[аи]\s+для)/i;

// Комплектующие с приоритетом (СЖО AIO, ОЗУ/SSD для ноутбуков, термопаста).
const EARLY_COMPONENTS_RE =
  /(?:^\s*(?:сжо|система\s+жидкостного\s+охлаждения|водян[а-яё]*\s+охлаждени|жидкостн[а-яё]*\s+охлаждени|термопаст|оперативн[а-яё]*\s+памят|модуль\s+памят|твердотельн[а-яё]*\s+накопител|накопитель\s+(?:ssd|hdd)|жестк[а-яё]*\s+диск|жёстк[а-яё]*\s+диск|процессор(?:[^а-яё]|$)|материнск[а-яё]*\s+плат|видеокарт|кулер\s|блок\s+питания\s|корпус\s)|(?:оперативн[а-яё]*\s+памят|модуль\s+памят|накопитель\s+ssd|жестк[а-яё]*\s+диск)\s+для\s+ноутбук)/i;

const PRINTER_NAME_RE =
  /(?:принтер|(?:^|[^а-яё])мфу(?:$|[^а-яё])|многофункциональн[а-яё]*\s+устройств|плоттер|копир(?:овальн|[^а-яё]|$)|laserjet|officejet|deskjet|smart\s+tank|inkjet\s+printer|\bpixma\b|i[\s-]?sensys|imageclass|imagerunner|\becosys\b|taskalfa|bizhub|workforce|ecotank|versalink|workcentre|phaser|altalink|pantum\s+[mpb]|ricoh\s+sp|brother\s+(?:hl|dcp|mfc))/i;
const PRINTER_CATEGORY_RE = /(?:принтер|(?:^|[^а-яё])мфу(?:$|[^а-яё])|печатн[а-яё]*\s+техник|многофункциональн)/i;

const MONOBLOCK_RE = /(?:моноблок|all[\s-]?in[\s-]?one|\baio\b|\bimac\b)/i;

const LAPTOP_NAME_RE =
  /(?:ноутбук|ультрабук|\bnotebook\b|\blaptop\b|\bmacbook\b|\bthinkpad\b|\bideapad\b|\bzenbook\b|\bvivobook\b|\belitebook\b|\bprobook\b|\blatitude\b|\binspiron\b|\bvostro\b|\bextensa\b|\baspire\b|\bswift\s+\d|\bmatebook\b|\bmagicbook\b|\bkatana\b|\bcyborg\b|\btuf\s+gaming\s+[af]\d|\brog\s+strix\s+g\d|\bvictus\b|\bomen\s+\d)/i;
const LAPTOP_CATEGORY_RE = /(?:ноутбук|ультрабук|notebook|laptop)/i;

const PC_NAME_RE =
  /(?:системн[а-яё]*\s+блок|настольн[а-яё]*\s+(?:пк|компьютер)|персональн[а-яё]*\s+компьютер|(?:^|[\s(/-])компьютер(?:[^а-яё]|$)|встраиваем[а-яё]*\s+компьютер|мини[\s-]?пк|mini[\s-]?pc|неттоп|\bnettop\b|рабоч[а-яё]*\s+станц|\bworkstation\b|\boptiplex\b|\bprodesk\b|\belitedesk\b|\bthinkcentre\b|\bveriton\b|mac\s+mini|mac\s+studio|тонк[а-яё]*\s+клиент|thin\s+client|(?:^|[^а-яё])пк\s+(?:в\s+сборе|игровой|офисный|настольный)|(?:^|\s)desktop\s+(?:pc|computer|tower|sff|mt|mini))/i;
const PC_CATEGORY_RE =
  /(?:системн[а-яё]*\s+блок|настольн[а-яё]*\s+пк|компьютер(?:ы|ов)?|неттоп|мини[\s-]?пк|рабоч[а-яё]*\s+станц|desktop\s+pc|\bpc\b)/i;

const COMPONENTS_NAME_RE =
  /(?:(?:^|[^а-яё])процессор(?:[^а-яё]|$)|\bcpu\b|\bryzen\b|core\s+i[3579]|core\s+ultra|\bceleron\b|\bpentium\b|\bxeon\b|\bathlon\b|материнск[а-яё]*\s+плат|мат\.?\s*плат|motherboard|mainboard|оперативн[а-яё]*\s+памят|модуль\s+памят|память\s+ddr|\bddr[345]\b|\bsodimm\b|\bso[\s-]?dimm\b|\budimm\b|\bdimm\b|твердотельн[а-яё]*\s+накопител|накопитель\s+ssd|\bssd\b|\bnvme\b|жестк[а-яё]*\s+диск|жёстк[а-яё]*\s+диск|\bhdd\b|видеокарт|графическ[а-яё]*\s+ускорител|\bgeforce\b|\brtx\s*\d|\bgtx\s*\d|radeon\s+rx|\bquadro\b|блок\s+питания\s+.*(?:\d{3,4}\s*(?:w|вт)|atx|sfx|80\+)|корпус\s+.*(?:atx|matx|micro[\s-]?atx|mini[\s-]?itx|midi[\s-]?tower|mid[\s-]?tower|mini[\s-]?tower|full[\s-]?tower|без\s+бп|с\s+бп|пк)|кулер\s+(?:для\s+(?:процессор|компьютерн|корпус)|башенн|\bcpu\b)|система\s+охлаждения|водян[а-яё]*\s+охлаждени|жидкостн[а-яё]*\s+охлаждени|вентилятор\s+для\s+корпус|термопаст)/i;
const COMPONENTS_CATEGORY_RE =
  /(?:комплектующ|процессор|материнск|оперативн[а-яё]*\s+памят|память|накопител|ssd|hdd|жестк[а-яё]*\s+диск|видеокарт|блоки\s+питания|корпус[аы]|охлаждени|кулер)/i;

function normalize(value?: string): string {
  return (value ?? "").replace(/\s+/g, " ").trim();
}

export function classifySupplierOffer(input: ClassifyOfferInput): SupplierCategoryId | null {
  const name = normalize(input.name);
  if (name.length < 3) return null;

  const hint = normalize([input.sheetName, input.categoryHint].filter(Boolean).join(" / "));
  const combined = hint ? `${hint} | ${name}` : name;

  // Уценка, б/у, ремонт, расходники, запчасти, аксессуары — отсекаем сразу.
  if (CONDITION_EXCLUDE_RE.test(combined)) return null;
  if (CONSUMABLES_NAME_RE.test(name) || CONSUMABLES_HINT_RE.test(hint)) return null;
  if (ACCESSORY_EXCLUDE_RE.test(name)) return null;
  if (NON_TARGET_HARDWARE_EXCLUDE_RE.test(name)) return null;

  // Обычные настольные мониторы не входят в 6 категорий (проверяем ДО hint-правил, но не трогаем «Компьютер с монитором»).
  if (STANDALONE_MONITOR_NAME_RE.test(name) && !PANEL_NAME_RE.test(name)) {
    return null;
  }

  // Панели (интерактивные / информационные / видеостены / All-in-One LED дисплеи).
  if (!PANEL_EXCLUDE_RE.test(name) && (PANEL_NAME_RE.test(name) || PANEL_NAME_RE.test(hint))) {
    return "panel";
  }

  // Комплектующие с приоритетом (СЖО AIO, ОЗУ/SSD для ноутбуков, термопаста) — до Моноблоков и Ноутбуков.
  if (EARLY_COMPONENTS_RE.test(name)) {
    return "components";
  }

  // Принтеры и МФУ проверяем ДО Моноблоков (так как у HP/Xiaomi МФУ часто пишутся как «All-in-One / AiO»).
  if (PRINTER_NAME_RE.test(name)) {
    return "printer";
  }

  // Моноблоки.
  if (MONOBLOCK_RE.test(name) || MONOBLOCK_RE.test(hint)) {
    return "monoblock";
  }

  // Ноутбуки.
  if (LAPTOP_NAME_RE.test(name)) {
    return "laptop";
  }

  // ПК (в том числе «Компьютер с монитором»).
  if (PC_NAME_RE.test(name)) {
    return "pc";
  }

  // Отдельные мониторы по категории.
  if (MONITOR_CATEGORY_RE.test(hint) && !COMPONENTS_NAME_RE.test(name)) {
    return null;
  }

  // Комплектующие.
  if (COMPONENTS_NAME_RE.test(name)) {
    return "components";
  }

  // Фоллбэк по секции/категории прайса (когда в строке модели нет слова «Ноутбук», как в Pulser/Al-Style).
  if (hint && !NON_TARGET_HARDWARE_EXCLUDE_RE.test(hint) && !ACCESSORY_EXCLUDE_RE.test(hint)) {
    if (LAPTOP_CATEGORY_RE.test(hint)) return "laptop";
    if (PC_CATEGORY_RE.test(hint)) return "pc";
    if (PRINTER_CATEGORY_RE.test(hint)) return "printer";
    if (COMPONENTS_CATEGORY_RE.test(hint)) return "components";
  }

  return null;
}
