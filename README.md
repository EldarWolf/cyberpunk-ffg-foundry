# Cyberpunk FFG for Foundry VTT

Два модуля для Star Wars FFG на Foundry VTT V14. Репозиторий открыт для установки и обновлений через GitHub Releases.

| Пакет | Назначение | Манифест для Foundry |
| --- | --- | --- |
| `cyberpunk-ffg-core` | Общее API и инфраструктура модулей | [Core](https://github.com/EldarWolf/cyberpunk-ffg-foundry/releases/latest/download/cyberpunk-ffg-core.json) |
| `cyberpunk-ffg-armory` | Инвентарь, экипировка, оружейные профили, добыча и торговля | [Armory](https://github.com/EldarWolf/cyberpunk-ffg-foundry/releases/latest/download/cyberpunk-ffg-armory.json) |

Первая сборка `0.0.1` содержит манифесты, зависимость Armory от Core и регистрацию API. Игровые механики появятся в последующих сборках.

## Установка

В настройках Foundry открой **Add-on Modules → Install Module**, вставь адрес манифеста Core и установи пакет. Повтори для Armory. В мире Star Wars FFG включи оба модуля. Проверку обновлений запускай в разделе **Add-on Modules**.

## Подготовка выпуска

1. Обнови `version` и тег в поле `download` обоих `module.json`. Адреса `manifest` остаются постоянными.
2. Собери манифесты и архивы командой `pwsh -NoProfile -File ./scripts/package.ps1 -Version 0.0.1`, подставив версию выпуска.
3. Опубликуй новый тег с двумя JSON-манифестами и двумя ZIP-архивами из `dist`. Последний выпуск раздаёт оба манифеста.
