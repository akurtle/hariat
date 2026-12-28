/** SYNTHETIC: names from St. John's, at rough spots, with made-up streets. */
export const PLACES = [
  { name: "Avalon Mall", street: "Kenmount Road", lat: 47.5609, lng: -52.7536 },
  { name: "Village Mall", street: "Topsail Road", lat: 47.5333, lng: -52.7536 },
  { name: "Signal Hill", street: "Signal Hill Road", lat: 47.5701, lng: -52.6819 },
  { name: "The Rooms", street: "Bonaventure Avenue", lat: 47.5656, lng: -52.7106 },
];

/** Where the traveller is: a downtown corner. */
export const HERE = { latitude: 47.5615, longitude: -52.7126 };

export const spotOf = (name: string) => {
  const p = PLACES.find((x) => x.name === name)!;
  return { latitude: p.lat, longitude: p.lng };
};
