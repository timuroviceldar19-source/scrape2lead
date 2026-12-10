import { describe, expect, it } from "vitest";
import { classifySupplierOffer } from "../../src/bitrix/suppliers/classify.js";

describe("classifySupplierOffer: 6 целевых категорий и строгий отсев лишнего", () => {
  it("определяет ПК, моноблоки, ноутбуки, комплектующие, панели и принтеры", () => {
    expect(classifySupplierOffer({ name: "Системный блок Alpha Office i5-12400/16GB/512GB SSD" })).toBe("pc");
    expect(classifySupplierOffer({ name: "Настольный компьютер Beta Pro i7/32GB/1TB", categoryHint: "Компьютеры" })).toBe("pc");
    expect(classifySupplierOffer({ name: "Мини-ПК Gamma Tiny N100/8GB/256GB" })).toBe("pc");

    expect(classifySupplierOffer({ name: "Моноблок Delta AIO 23.8 FHD i5/16GB/512GB" })).toBe("monoblock");
    expect(classifySupplierOffer({ name: "All-in-One 27 Ultra 7 16GB/1TB", categoryHint: "Моноблоки" })).toBe("monoblock");

    expect(classifySupplierOffer({ name: "Ноутбук Epsilon Book 15.6 i5-1335U/16GB/512GB" })).toBe("laptop");
    expect(classifySupplierOffer({ name: "Model X515 i3-1215U/8GB/256GB", categoryHint: "010_Ноутбуки" })).toBe("laptop");

    expect(classifySupplierOffer({ name: "Процессор Core i5-14400 OEM", categoryHint: "Процессоры" })).toBe("components");
    expect(classifySupplierOffer({ name: "Материнская плата B760M DDR5" })).toBe("components");
    expect(classifySupplierOffer({ name: "Оперативная память 16GB DDR4 3200MHz SODIMM" })).toBe("components");
    expect(classifySupplierOffer({ name: "Твердотельный накопитель SSD 1TB M.2 NVMe" })).toBe("components");
    expect(classifySupplierOffer({ name: "Видеокарта RTX 4060 8GB GDDR6" })).toBe("components");
    expect(classifySupplierOffer({ name: "Блок питания 650W ATX 80+ Bronze", categoryHint: "Блоки питания" })).toBe("components");
    expect(classifySupplierOffer({ name: "Корпус Midi-Tower ATX без БП", categoryHint: "Корпуса" })).toBe("components");
    expect(classifySupplierOffer({ name: "Кулер для процессора 4 тепловые трубки" })).toBe("components");

    expect(classifySupplierOffer({ name: "Интерактивная панель 75\" 4K Android 13" })).toBe("panel");
    expect(classifySupplierOffer({ name: "Информационная панель 55\" Digital Signage 24/7" })).toBe("panel");

    expect(classifySupplierOffer({ name: "Принтер лазерный A4 30 стр/мин дуплекс" })).toBe("printer");
    expect(classifySupplierOffer({ name: "МФУ лазерное A4 печать/сканер/копир Wi-Fi" })).toBe("printer");
  });

  it("жёстко отбрасывает телефоны, сумки, кабели, расходники, технику и уценку", () => {
    const rejected: Array<{ name: string; categoryHint?: string }> = [
      { name: "Смартфон Demo Phone 15 128GB Black", categoryHint: "GSM" },
      { name: "Планшет 10.9\" 64GB Wi-Fi" },
      { name: "Сумка для ноутбука 15.6\" чёрная", categoryHint: "Ноутбуки" },
      { name: "Рюкзак для ноутбука 16\" серый", categoryHint: "Ноутбуки" },
      { name: "Кабель HDMI 2.1 3 метра" },
      { name: "Картридж лазерный чёрный 2600 стр для принтера", categoryHint: "Принтеры" },
      { name: "Тонер-картридж совместимый 1500 стр" },
      { name: "Чернила оригинальные чёрные 70 мл" },
      { name: "Фотобарабан (Drum Unit) для МФУ" },
      { name: "Принтер этикеток термотрансферный 203 dpi" },
      { name: "Термопринтер чеков 80мм USB" },
      { name: "Монитор 24\" IPS Full HD 75Hz", categoryHint: "Мониторы" },
      { name: "Кондиционер настенный 12000 BTU" },
      { name: "Игровое кресло экокожа чёрное" },
      { name: "Клавиатура беспроводная USB" },
      { name: "Мышь оптическая проводная USB" },
      { name: "Коммутатор неуправляемый 24 порта Gigabit" },
      { name: "Маршрутизатор Wi-Fi 6 AX3000" },
      { name: "ИБП 1000VA линейно-интерактивный" },
      { name: "Флеш-накопитель USB 64GB 3.2" },
      { name: "Внешний жесткий диск 2TB USB 3.0" },
      { name: "Патч-панель 24 порта Cat.6 1U" },
      { name: "Кронштейн настенный для интерактивной панели 75\"" },
      { name: "Зарядное устройство для ноутбука 65W Type-C" },
      { name: "Ноутбук 15.6 i5/16/512 (уценка, потертость корпуса)" },
      { name: "Системный блок i5/16/512 — из ремонта" },
      { name: "Услуга расширенной гарантии на ноутбук 3 года" }
    ];

    for (const item of rejected) {
      expect(classifySupplierOffer(item), item.name).toBeNull();
    }
  });

  it("не отбрасывает ПК в комплекте с монитором и интерактивную панель со стойкой", () => {
    expect(classifySupplierOffer({ name: "Компьютер в сборе i5/16GB/512GB с монитором 24\"" })).toBe("pc");
    expect(classifySupplierOffer({ name: "Интерактивная панель 65\" 4K в комплекте с мобильной стойкой" })).toBe("panel");
  });

  it("корректно разводит краевые случаи из реальных прайсов (СЖО AIO, ОЗУ для ноутбука, англ. аксессуары, ЗИП)", () => {
    // СЖО с пометкой AIO — комплектующие, а не моноблок.
    expect(classifySupplierOffer({ name: "СЖО Cooling Pro 240 ARGB, AIO, 120mm fan" })).toBe("components");
    // ОЗУ для ноутбука — комплектующие, а не ноутбук.
    expect(classifySupplierOffer({ name: "Оперативная память для ноутбука 8GB DDR4 3200MHz SO-DIMM" })).toBe("components");
    // Большой LED-дисплей All-in-One — панель, а не моноблок.
    expect(classifySupplierOffer({ name: "All in One LED дисплей 135\" 1920x1080" })).toBe("panel");
    // Принтер в широкой категории «Оргтехника и расходные материалы» проходит.
    expect(classifySupplierOffer({ name: "Принтер лазерный A4 25 стр/мин", categoryHint: "Оргтехника и расходные материалы / Принтеры" })).toBe("printer");
    // МФУ с пометкой AiO / All-in-One — это принтер, а не моноблок.
    expect(classifySupplierOffer({ name: "МФУ Smart Tank 580 AiO цветной A4 WiFi" })).toBe("printer");
    expect(classifySupplierOffer({ name: "МФУ струйное Wireless All-in-One Inkjet Printer" })).toBe("printer");

    // Реальный шум, который должен быть жёстко отброшен.
    const noisy = [
      { name: "Подставка-держатель Desktop Phone Stand" },
      { name: "KeyBoard + mouse, USB, Combo Desktop" },
      { name: "Bag for notebook 15.6 briefcase" },
      { name: "Security lock for notebook 1.8m" },
      { name: "Cable power (ноутбук) 1.8m" },
      { name: "3m LC-LC OM3 MMF Cable" },
      { name: "Rack Micro Form Factor All-in-One Stand" },
      { name: "Монитор Pro 27 IPS FHD", categoryHint: "Мониторы и моноблоки" },
      { name: "Монитор жидкокристаллический 24 FHD VA", categoryHint: "Мониторы и профессиональные панели" },
      { name: "Планшетный компьютер 11.5 8GB/256GB" },
      { name: "USB-приемник Bolt" },
      { name: "Презентер R400 2.4 GHz" },
      { name: "Уц. Дисплей для ноутбука 15" },
      { name: "Power adapter for notebook 90W" },
      { name: "USB-C 65W GaN Laptop Charger" },
      { name: "Сепаратор для принтеров LJ 1010" },
      { name: "Резинка ролика захвата бумаги для принтеров" },
      { name: "Настенное крепление для панели 65\"" },
      { name: "Аудиопроцессор цифровой 8 входов DSP" },
      { name: "Крепёж для монтажа на панель" },
      { name: "Комплект роликов автоподатчика для WorkCentre 5845" },
      { name: "Блок проявки для VersaLink C7120" }
    ];
    for (const item of noisy) {
      expect(classifySupplierOffer(item), item.name).toBeNull();
    }
  });
});
