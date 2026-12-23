// Builds lists.json (custom item tabs). Run: node make-lists.js
// Barrens Merchant's Favor: Waylaid Crate fill items. One crate takes ONE of its listed bundles.
// Source: wow-professions.com and method.gg guides, ids checked by name. Favor values are single-source.
const fs = require('fs');
const crates = [
  // [crate name, crate id, favor, [[item, id, qty], ...]]
  ['Apprentice Textiles', 248684, 5, [['Linen Cloth', 2589, 40], ['Light Leather', 2318, 20]]],
  ['Apprentice Ore', 248683, 5, [['Copper Ore', 2770, 20], ['Tin Ore', 2771, 20]]],
  ['Apprentice Herbs', 248682, 5, [['Peacebloom', 2447, 20], ['Silverleaf', 765, 20], ['Earthroot', 2449, 10], ['Mageroyal', 785, 10], ['Briarthorn', 2450, 10]]],
  ['Apprentice Curiosities', 248685, 5, [['Strange Dust', 10940, 20], ['Greater Magic Essence', 10939, 4], ['Small Glimmering Shard', 10978, 6], ['Large Glimmering Shard', 11084, 2]]],
  ['Apprentice Fabrics', 248702, 10, [['Cured Light Hide', 4231, 2], ['Bolt of Linen Cloth', 2996, 20]]],
  ['Apprentice Ingots', 248703, 10, [['Copper Bar', 2840, 20], ['Tin Bar', 3576, 20], ['Bronze Bar', 2841, 10]]],
  ['Apprentice Parts', 248704, 10, [['Handful of Copper Bolts', 4359, 16], ['Copper Tube', 4361, 16], ['Copper Modulator', 4363, 4]]],
  ['Journeyman Textiles', 248688, 10, [['Wool Cloth', 2592, '40 (one guide says 20)'], ['Silk Cloth', 4306, 40], ['Medium Leather', 2319, 20]]],
  ['Journeyman Ore', 248687, 10, [['Silver Ore', 2775, 10], ['Iron Ore', 2772, 20]]],
  ['Journeyman Herbs', 248686, 10, [['Stranglekelp', 3820, 10], ['Bruiseweed', 2453, 10], ['Wild Steelbloom', 3355, 10], ['Grave Moss', 3369, 10], ['Kingsblood', 3356, 10]]],
  ['Journeyman Curiosities', 248689, 10, [['Soul Dust', 11083, 20], ['Greater Astral Essence', 11082, 4], ['Small Glowing Shard', 11138, 6], ['Large Glowing Shard', 11139, 2]]],
  ['Journeyman Fabrics', 248705, 20, [['Bolt of Woolen Cloth', 2997, 6], ['Bolt of Silk Cloth', 4305, 10], ['Cured Medium Hide', 4233, 2]]],
  ['Journeyman Ingots', 248706, 20, [['Silver Bar', 2842, 10], ['Iron Bar', 3575, 20]]],
  ['Journeyman Parts', 248707, 20, [['Bronze Tube', 4371, 8], ['Whirring Bronze Gizmo', 4375, 7], ['Bronze Framework', 4382, 4], ['Gold Power Core', 10558, '45 (looks wrong, check in game)']]],
  ['Expert Textiles', 248693, 15, [['Mageweave Cloth', 4338, 40], ['Heavy Leather', 4234, 20]]],
  ['Expert Ore', 248692, 15, [['Gold Ore', 2776, 10], ['Mithril Ore', 3858, 20]]],
  ['Earthly Expert Herbs', 248690, 15, [['Liferoot', 3357, 20], ['Fadeleaf', 3818, 10], ['Goldthorn', 3821, 10], ["Khadgar's Whisker", 3358, 10]]],
  ['Flowering Expert Herbs', 248691, 15, [['Wintersbite', 3819, 10], ['Firebloom', 4625, 10], ['Purple Lotus', 8831, 20], ["Arthas' Tears", 8836, 10]]],
  ['Expert Curiosities', 248694, 15, [['Vision Dust', 11137, 20], ['Greater Mystic Essence', 11135, 4], ['Small Radiant Shard', 11177, 6], ['Large Radiant Shard', 11178, 2]]],
  ['Expert Fabrics', 248708, 30, [['Bolt of Mageweave', 4339, 8], ['Cured Heavy Hide', 4236, 2]]],
  ['Expert Ingots', 248709, 30, [['Mithril Bar', 3860, 20], ['Steel Bar', 3859, 15], ['Gold Bar', 3577, 10]]],
  ['Expert Parts', 248710, 30, [['Iron Strut', 4387, 8], ['Mithril Tube', 10559, 5], ['Unstable Trigger', 10560, 12], ['Mithril Casing', 10561, 5]]],
  ['Artisan Textiles', 248698, 20, [['Runecloth', 14047, 40], ['Thick Leather', 4304, 20], ['Rugged Leather', 8170, 20]]],
  ['Artisan Ore', 248697, 20, [['Truesilver Ore', 7911, 10], ['Thorium Ore', 10620, 20], ['Dark Iron Ore', 11370, 20]]],
  ['Earthly Artisan Herbs', 248695, 20, [['Golden Sansam', 13464, 10], ['Sungrass', 8838, 20], ['Blindweed', 8839, 10], ['Ghost Mushroom', 8845, 10], ['Gromsblood', 8846, 10]]],
  ['Flowering Artisan Herbs', 248696, 20, [['Dreamfoil', 13463, 20], ['Mountain Silversage', 13465, 20], ['Plaguebloom', 13466, 20], ['Icecap', 13467, 20]]],
  ['Artisan Curiosities', 248699, 20, [['Dream Dust', 11176, 20], ['Greater Nether Essence', 11175, 4], ['Small Brilliant Shard', 14343, 6], ['Large Brilliant Shard', 14344, 2]]],
  ['Artisan Fabrics', 248711, 40, [['Bolt of Runecloth', 14048, 8], ['Cured Thick Hide', 8172, 2]]],
  ['Artisan Ingots', 248712, 40, [['Dark Iron Bar', 11371, 2], ['Truesilver Bar', 6037, 10], ['Thorium Bar', 12359, 20]]],
  ['Artisan Parts', 248713, 40, [['Thorium Widget', 15994, 5], ['Truesilver Transformer', 18631, 5], ['Thorium Tube', 16000, 2]]],
];
const items = [];
for (const [crate, crateId, favor, fills] of crates) {
  for (const [name, id, qty] of fills) items.push({ id, name, crate, favor, qty: typeof qty === 'number' ? qty : parseInt(qty, 10), note: `${crate} crate · ${qty} per crate · ${favor} Favor` });
  items.push({ id: crateId, name: `Waylaid Crate: ${crate}`, crate, favor, note: `The crate itself · ${favor} Favor when filled and handed in` });
}
// Craftsman's Writ delivery quests: each writ asks for ONE crafted item (Crafted Solid Shot: 200), bought or made.
// Source: aidvir.github.io/wow-forever-favor dataset, cross-checked against two other guides; ids checked by name.
// (A)/(H) = that dataset flags the writ as Alliance-only / Horde-only (single source).
const writs = {
  Journeyman: [175, '1g', {
    Alchemy: 'Elixir of Ogre Strength:3391:A, Elixir of Wisdom:3383, Lesser Mana Potion:3385:H, Shadow Protection Potion:6048, Free Action Potion:5634:A, Elixir of Lesser Agility:3390:H, Lesser Troll\'s Blood Elixir:3388, Elixir of Defense:8951, Draught of Water Breathing:5996',
    Blacksmithing: 'Pearl-handled Dagger:5540:H, Golden Rod:11128, Iridescent Hammer:5541, Silver Skeleton Key:15869, Heavy Bronze Mace:3491:A, Rough Bronze Leggings:2865:A, Green Iron Gauntlets:3485, Big Bronze Knife:3848:A, Green Iron Boots:3484:H',
    Engineering: 'Ornate Spyglass:5507:H, Explosive Sheep:4384:A, Moonsight Rifle:4383:H, Minor Recombobulator:4381, Practice Lock:6712:A, Shadow Goggles:4373, Gnomish Universal Remote:7506, Big Bronze Bomb:4380, Crafted Solid Shot:8069::200',
    Leatherworking: 'Heavy Leather Ball:18662, Fine Leather Pants:5958:H, Herbalist\'s Gloves:7349, Dark Leather Tunic:2317, Pilferer\'s Gloves:7358, Heavy Quiver:7371:H, Dark Leather Shoulders:4252:H, Barbaric Gloves:4254, Red Whelp Gloves:7284',
    Tailoring: 'Lesser Wizard\'s Robe:5766:H, Blue Overalls:6263, Azure Silk Hood:7048, Small Silk Pack:4245:H, Phoenix Pants:4317, Red Woolen Boots:4313, Colorful Kilt:10048, Greater Adept\'s Robe:6264:A, Spider Silk Slippers:4321:H',
  }],
  Expert: [225, '2g 50s', {
    Alchemy: 'Frost Protection Potion:6050, Lesser Invisibility Potion:3823, Lesser Stoneshield Potion:4623, Nature Protection Potion:6052, Catseye Draught:10592, Great Rage Potion:5633, Mana Potion:3827, Fire Protection Potion:6049, Shadow Oil:3824, Goblin Rocket Fuel:9061, Elixir of Agility:8949, Wildvine Potion:9144',
    Blacksmithing: 'Steel Plate Helm:7922, Inlaid Mithril Cylinder:9060, Steel Weapon Chain:6041, Ornate Mithril Shoulders:7928, Blue Glittering Axe:7942, Moonsteel Broadsword:3853, Golden Scale Coif:3837, Solid Sharpening Stone:7964, Wicked Mithril Blade:7943, Truesilver Rod:11144, Golden Scale Gauntlets:9366, Heavy Mithril Axe:7941',
    Engineering: 'Mechanical Dragonling:4396, Advanced Target Dummy:4392, Craftsman\'s Monocle:4393, Goblin Land Mine:4395, Catseye Ultra Goggles:10501, Unstable Trigger:10560, Flash Bomb:4852, Fire Goggles:10500, Mithril Frag Bomb:10514, Gyromatic Micro-Adjustor:10498, Mechanical Repair Kit:11590, Dark Iron Bomb:16005',
    Leatherworking: 'Comfortable Leather Hat:8174, Guardian Cloak:5965, Dusky Bracers:7378, Wild Leather Helmet:8214, Wild Leather Shoulders:8210, Quickdraw Quiver:8217, Swift Boots:7391, Nightscape Shoulders:8192, Big Voodoo Mask:8201, Big Voodoo Robe:8200, Turtle Scale Breastplate:8189, Thick Leather Ammo Pouch:8218',
    Tailoring: 'Mageweave Bag:10050, Shadoweave Gloves:10023, Crimson Silk Robe:7063, Shadoweave Robe:10004, Enchanted Mageweave Pouch:22246, Star Belt:4329, Black Mageweave Vest:9998, Red Mageweave Pants:10009, Orange Martial Shirt:10052, White Bandit Mask:10008, Cindercloth Robe:10042, Earthen Silk Belt:7061',
  }],
  Artisan: [300, '6g', {
    Alchemy: 'Potion of Demon Slaying:9224, Dreamless Sleep Potion:12190, Greater Fire Protection Potion:13457, Draught of Detect Demon:9233, Gift of Arthas:9088, Flask of Chromatic Resistance:13513, Limited Invulnerability Potion:3387, Major Rejuvenation Potion:18253, Distilled Firewater:246948',
    Blacksmithing: 'Radiant Circlet:12417, Radiant Belt:12416, Orcish War Leggings:7929, Mithril Spurs:7969, Imperial Plate Chest:12422, Darkrune Gauntlets:20549, Huge Thorium Battleaxe:12775, Arcanite Skeleton Key:15872, Ebon Shiv:7947',
    Engineering: 'Masterwork Target Dummy:16023, Green Lens:10504, Lifelike Mechanical Toad:15996, Gnomish Alarm-O-Bot:18645, Goblin Jumper Cables XL:18587, Field Repair Bot 74A:18232, Truesilver Transformer:18631, Sniper Scope:10548, Tranquil Mechanical Yeti:21277',
    Leatherworking: 'Wicked Leather Pants:15087, Gordok Ogre Suit:18258, Volcanic Breastplate:15053, Runic Leather Headband:15094, Wicked Leather Bracers:15084, Chimeric Vest:15075, Heavy Scorpid Helm:15080, Runic Leather Bracers:15092, Frostsaber Boots:15071',
    Tailoring: 'Wizardweave Turban:14130, Runecloth Bag:14046, Runecloth Boots:13864, Tuxedo Jacket:10036, Felcloth Boots:14108, Cenarion Herb Bag:22251, Shadoweave Mask:10025, Ghostweave Vest:14141, Soul Pouch:21340',
  }],
};
// Where each writ is handed in, and the neutral auction house nearest to that spot (straight line, same continent).
// writ-turnins.json: turn-in NPCs keyed by the item the writ asks for, plus the three neutral auction house towns.
const turn = JSON.parse(fs.readFileSync(__dirname + '/writ-turnins.json', 'utf8'));
function delivery(id) {
  const t = turn.items[id]; if (!t) return null;
  const best = turn.neutralAH.filter((a) => a.p[0] === t.p[0])
    .map((a) => ({ ah: a.name, ahYards: Math.round(Math.hypot(a.p[1] - t.p[1], a.p[2] - t.p[2]) / 10) * 10, ahZone: a.zone === t.zone }))
    .map((a) => ({ ...a, nearAh: a.ahYards <= 300 })) // in the town itself
    .sort((a, b) => a.ahYards - b.ahYards)[0];
  // nearest city auction house of each faction, the same way: { horde: { ah, yards }, alliance: { ah, yards } }
  const fac = {};
  for (const [f, towns] of Object.entries(turn.factionAH || {})) {
    const b = towns.filter((a) => a.p[0] === t.p[0]).map((a) => ({ ah: a.name, yards: Math.round(Math.hypot(a.p[1] - t.p[1], a.p[2] - t.p[2]) / 10) * 10 })).sort((a, b) => a.yards - b.yards)[0];
    if (b) fac[f] = b;
  }
  return { deliver: `${t.npc}, ${t.zone} (${t.x}, ${t.y})`, ...best, fac };
}
const writItems = [];
for (const [tier, [rep, coin, profs]] of Object.entries(writs)) {
  for (const [prof, text] of Object.entries(profs)) {
    for (const part of text.split(', ')) {
      const [name, id, side, qty] = part.split(':');
      const del = delivery(+id);
      writItems.push({
        id: +id, name, tier, profession: prof, ...(del || {}),
        note: `${tier} writ · ${prof}${qty ? ` · ${qty} needed` : ''} · ${rep} reputation, coin pouch up to ${coin}` +
          (side === 'A' ? ' · flagged Alliance-only' : side === 'H' ? ' · flagged Horde-only' : '') +
          (del ? ` · deliver to ${del.deliver}` : ' · delivery location not known'),
      });
    }
  }
}
[['Journeyman', 262888], ['Expert', 262889], ['Artisan', 262890]].forEach(([t, id]) =>
  writItems.push({ id, name: `Sealed ${t}'s Writ`, tier: t, note: `The sealed envelope · opens into a random ${t} writ` }));

fs.writeFileSync(__dirname + '/lists.json', JSON.stringify([{
  key: 'favor', name: "Barrens Merchant's Favor",
  note: "Waylaid Crate delivery items for Merchant's Favor (Durotar Supply and Logistics, west of the Crossroads). A crate takes one of its listed bundles, not all.",
  items,
}, {
  key: 'writs', name: "Craftsman's Writs",
  note: "Items the Craftsman's Writ delivery quests ask for: one crafted item per writ, handed to a customer NPC for reputation and a coin pouch. No profession needed, the item can be bought.",
  items: writItems,
}], null, 1));
console.log(items.length + ' crate items, ' + writItems.length + ' writ items written');
