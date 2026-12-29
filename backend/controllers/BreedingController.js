import Breeding from '../models/Breeding.js';
import Reptile from '../models/Reptile.js';
import mongoose from 'mongoose';
import QRCode from 'qrcode';
import { logAction } from "../utils/logAction.js";
import User from '../models/User.js';

// Utility function to avoid duplicate pairs in the same year
async function isDuplicatePair(maleId, femaleId, year, userId) {
  return await Breeding.exists({ male: maleId, female: femaleId, year, user: userId });
}

function hasBreedingAccess(subscription) {
  if (!subscription) return false;

  const { plan = 'NEOPHYTE', status } = subscription;
  const allowedStatus = ['active', 'pending_cancellation', 'processing'];
  const restrictedPlans = ['NEOPHYTE', 'APPRENTICE'];

  return allowedStatus.includes(status) && !restrictedPlans.includes(plan);
}

// Delete entire breeding pair
export const deleteBreeding = async (req, res) => {
  try {
    const { breedingId } = req.params;
    const userId = req.user.userid;

    const userPlan = await User.findById(userId).select('subscription');
    if (!userPlan) return res.status(401).json({ error: req.t('user_notFound') });

    if (!hasBreedingAccess(userPlan.subscription)) {
      return res.status(403).json({ error: req.t('premium_plan') });
    }

    const breeding = await Breeding.findOne({ _id: breedingId, user: userId });
    if (!breeding) return res.status(404).json({ error: req.t('breeding_notFound') });

    if (breeding.processedStats) {
      const male = await Reptile.findById(breeding.male);
      const fem = await Reptile.findById(breeding.female);
      if (male && fem) {
        male.stats.breedings = Math.max(0, male.stats.breedings - 1);
        fem.stats.breedings = Math.max(0, fem.stats.breedings - 1);
        if (breeding.outcome === 'Success') {
          male.stats.successCount = Math.max(0, male.stats.successCount - 1);
          fem.stats.successCount = Math.max(0, fem.stats.successCount - 1);
          male.stats.offspringCount = Math.max(0, male.stats.offspringCount - (breeding.clutchSize?.hatchedOrBorn || 0));
          fem.stats.offspringCount = Math.max(0, fem.stats.offspringCount - (breeding.clutchSize?.hatchedOrBorn || 0));
        }
        await male.save();
        await fem.save();
      }
    }

    await breeding.deleteOne();
    await logAction(userId, "Delete Breeding");

    res.status(200).json({ message: req.t('breeding_deleted') });
  } catch (err) {
    console.error('Errore cancellazione breeding:', err);
    res.status(500).json({ error: req.t('server_error') });
  }
};


// Basic function: Create a new pairing session
export const createBreedingPair = async (req, res) => {
  try {
    const { male, female, year, species, morphCombo, isLiveBirth } = req.body;
    const user = req.user.userid;
    const userPlan = await User.findById(req.user.userid).select('subscription');
    if (!userPlan) return res.status(401).json({ error: req.t('user_notFound') });

    if (!hasBreedingAccess(userPlan.subscription)) {
      return res.status(403).json({ error: req.t('premium_plan') });
    }
    if (!mongoose.Types.ObjectId.isValid(male) || !mongoose.Types.ObjectId.isValid(female)) {
      return res.status(400).json({ error: req.t('invalid_value') });
    }

    if (male === female) {
      return res.status(400).json({ error: req.t('breeding_same_reptile') });
    }

const [maleReptile, femaleReptile] = await Promise.all([
            Reptile.findOne({ _id: male, user, status: 'active' }), // <-- Aggiunto status
            Reptile.findOne({ _id: female, user, status: 'active' }), // <-- Aggiunto status
        ]);
        
    if (!maleReptile || !femaleReptile) {
      return res.status(404).json({ error: req.t('breeding_reptile_notFound') });
    }

    if (maleReptile.sex !== 'M' || femaleReptile.sex !== 'F') {
      return res.status(400).json({ error: req.t('breeding_invalid_sex') });
    }

    const duplicate = await isDuplicatePair(male, female, year, user);
    if (duplicate) {
      return res.status(409).json({ error: req.t('breeding_duplicate_year') });
    }

    const newBreeding = await Breeding.create({
      male, female, year, species, morphCombo, isLiveBirth, user
    });
    await logAction(req.user.userid, "Create Breeding");

    res.status(201).json(newBreeding);
  } catch (err) {
    console.error('Breeding creation error:', err);
    res.status(500).json({ error: req.t('server_error') });
  }
};

// Adding events (Ovulation, Incubation, etc.)
export const addBreedingEvent = async (req, res) => {
  try {
    const { breedingId } = req.params;
    const { type, date, notes } = req.body;
    const user = req.user.userid;
    const userPlan = await User.findById(req.user.userid).select('subscription');
    if (!userPlan) return res.status(401).json({ error: req.t('user_notFound') });

    if (!hasBreedingAccess(userPlan.subscription)) {
      return res.status(403).json({ error: req.t('premium_plan') });
    }
    const breeding = await Breeding.findOne({ _id: breedingId, user });
    if (!breeding) {
      return res.status(404).json({ error: req.t('breeding_notFound') });
    }

    const sameWeekEvents = breeding.events.filter(e =>
      e.type === type && Math.abs(new Date(date) - new Date(e.date)) < 7 * 24 * 60 * 60 * 1000
    );
    if (sameWeekEvents.length > 0) {
      return res.status(409).json({ error: req.t('breeding_event_same_week', { type }) });
    }
    await logAction(req.user.userid, "Add event Breeding");

    breeding.events.push({ type, date, notes });
    await breeding.save();
    res.status(200).json(breeding);
  } catch (err) {
    console.error('Breeding event error:', err);
    res.status(500).json({ error: req.t('server_error') });
  }
};

// Filter by year
export const getBreedingByYear = async (req, res) => {
  try {
    const user = req.user.userid;
    const { year } = req.query;
    const userPlan = await User.findById(req.user.userid).select('subscription');
    if (!userPlan) return res.status(401).json({ error: req.t('user_notFound') });

    if (!hasBreedingAccess(userPlan.subscription)) {
      return res.status(403).json({ error: req.t('premium_plan') });
    }
    const filter = { user };
    if (year) {
      filter.year = parseInt(year);
    }

    const breedings = await Breeding.find(filter)
      .populate('male', 'name species morph')
      .populate('female', 'name species morph')
      .sort({ year: -1 });

    res.status(200).json(breedings);
  } catch (err) {
    console.error('Errore fetch breeding:', err);
    res.status(500).json({ error: req.t('server_error') });
  }
};

// Update on results and outcomes
export const updateBreedingOutcome = async (req, res) => {
  try {
    const { breedingId } = req.params;
    const { clutchSize, outcome } = req.body;
    const user = req.user.userid;
    const userPlan = await User.findById(req.user.userid).select('subscription');
    if (!userPlan) return res.status(401).json({ error: req.t('user_notFound') });

    if (!hasBreedingAccess(userPlan.subscription)) {
      return res.status(403).json({ error: req.t('premium_plan') });
    }
    const breeding = await Breeding.findOne({ _id: breedingId, user });
    if (!breeding) {
      return res.status(404).json({ error: req.t('breeding_notFound') });
    }

    if (!breeding.processedStats) {
      const male = await Reptile.findById(breeding.male);
      const fem = await Reptile.findById(breeding.female);
      male.stats.breedings++;
      fem.stats.breedings++;
      if (outcome === 'Success') {
        male.stats.successCount++;
        fem.stats.successCount++;
        male.stats.offspringCount += (clutchSize?.hatchedOrBorn || 0);
        fem.stats.offspringCount += (clutchSize?.hatchedOrBorn || 0);
      }
      await male.save();
      await fem.save();
      breeding.processedStats = true;
    }
    breeding.outcome = outcome;
    breeding.clutchSize = clutchSize;
    await breeding.save();
    res.status(200).json(breeding);
  } catch (err) {
    console.error('Outcome update error:', err);
    res.status(500).json({ error: req.t('server_error') });
  }
};

// Delete event
export const deleteBreedingEvent = async (req, res) => {
  try {
    const { breedingId, eventId } = req.params;
    const userPlan = await User.findById(req.user.userid).select('subscription');
    if (!userPlan) return res.status(401).json({ error: req.t('user_notFound') });

    if (!hasBreedingAccess(userPlan.subscription)) {
      return res.status(403).json({ error: req.t('premium_plan') });
    }

    const userId = toObjectId(req.user.userid);
    const breeding = await Breeding.findOne({ _id: breedingId, user: userId });
    if (!breeding) return res.status(404).json({ error: req.t('breeding_notFound') });

    const mongooseEventId = new mongoose.Types.ObjectId(eventId);
    const eventToRemove = breeding.events.id(mongooseEventId);
    if (!eventToRemove) return res.status(404).json({ error: req.t('event_notFound') });

    breeding.events.pull(mongooseEventId);
    await logAction(req.user.userid, "Delete Breeding");
    await breeding.save();

    res.status(200).json({ message: req.t('event_delete'), breeding });
  } catch (err) {
    console.error('Errore delete breeding event:', err);
    res.status(500).json({ error: req.t('server_error') });
  }
};

// Update event
export const updateBreedingEvent = async (req, res) => {
  const { breedingId, eventId } = req.params;
  const { type, date, notes } = req.body;
  const userPlan = await User.findById(req.user.userid).select('subscription');
  if (!userPlan) return res.status(401).json({ error: req.t('user_notFound') });

  if (!hasBreedingAccess(userPlan.subscription)) {
    return res.status(403).json({ error: req.t('premium_plan') });
  }
  const breeding = await Breeding.findOne({ _id: breedingId, user: req.user.userid });
  if (!breeding) return res.status(404).json({ error: req.t('breeding_notFound') });
  const ev = breeding.events.id(eventId);
  if (!ev) return res.status(404).json({ error: req.t('event_notFound') });
  ev.type = type; ev.date = date; ev.notes = notes;
  await breeding.save();
  res.json(breeding);
};

// Success rate
export const getSuccessRate = async (req, res) => {
  try {
    const user = req.user.userid;
    const userPlan = await User.findById(req.user.userid).select('subscription');
    if (!userPlan) return res.status(401).json({ error: req.t('user_notFound') });

    if (!hasBreedingAccess(userPlan.subscription)) {
      return res.status(403).json({ error: req.t('premium_plan') });
    }

    const totalBreedings = await Breeding.countDocuments({ user });
    if (totalBreedings === 0) return res.json({ successRate: 0 });

    const successfulBreedings = await Breeding.countDocuments({ user, outcome: 'Success' });
    const successRate = (successfulBreedings / totalBreedings) * 100;

    res.json({ successRate: successRate.toFixed(2) });
  } catch (err) {
    console.error('Reproductive success calculation error:', err);
    res.status(500).json({ error: req.t('server_error') });
  }
};

// Incubation stats
export const getIncubationStats = async (req, res) => {
  try {
    const user = req.user.userid;
    const userPlan = await User.findById(req.user.userid).select('subscription');
    if (!userPlan) return res.status(401).json({ error: req.t('user_notFound') });

    if (!hasBreedingAccess(userPlan.subscription)) {
      return res.status(403).json({ error: req.t('premium_plan') });
    }

    const breedings = await Breeding.find({ user }).select('species events');
    const incubationMap = {};

    breedings.forEach(b => {
      const eggLaid = b.events.find(e => e.type === 'Egg Laid');
      const hatching = b.events.find(e => e.type === 'Hatching');
      if (eggLaid && hatching) {
        const durationMs = new Date(hatching.date) - new Date(eggLaid.date);
        if (durationMs >= 0) {
          const durationDays = durationMs / (1000 * 60 * 60 * 24);
          if (!incubationMap[b.species]) incubationMap[b.species] = [];
          incubationMap[b.species].push(durationDays);
        }
      }
    });

    const incubationStats = Object.entries(incubationMap).map(([species, durations]) => {
      const sum = durations.reduce((a, b) => a + b, 0);
      const avg = sum / durations.length;
      return { species, averageIncubationDays: avg.toFixed(1), count: durations.length };
    });

    res.json(incubationStats);
  } catch (err) {
    console.error('Incubation calculation error for species:', err);
    res.status(500).json({ error: req.t('server_error') });
  }
};

function toObjectId(id) {
  if (mongoose.Types.ObjectId.isValid(id)) return new mongoose.Types.ObjectId(id);
  throw new Error('Invalid ObjectId');
}

export const registerHatching = async (req, res) => {
    try {
        const { breedingId } = req.params;
        const { numberOfBabies, hatchDate } = req.body;
        
        const userId = req.user.userid; 

        // 1. Trova la riproduzione verificando l'id e l'utente corretto
        const breeding = await Breeding.findOne({ _id: breedingId, user: userId })
                                       .populate('female')
                                       .populate('male');
        
        if (!breeding) {
            return res.status(404).json({ message: "Riproduzione non trovata o non autorizzata." });
        }

        if (breeding.status === 'Completed') {
            return res.status(400).json({ message: "Questa riproduzione è già stata completata in precedenza." });
        }

        // 2. Prepara l'array dei nuovi cuccioli da inserire
        const newReptiles = [];
        const motherName = breeding.female?.name || 'Sconosciuta';
        const species = breeding.female?.species || 'Non specificata';

        // Usiamo un ciclo che supporta l'await (in questo caso for...of o for classico)
        for (let i = 1; i <= numberOfBabies; i++) {
            // Generiamo l'ID prima di inserirlo nel DB
            const babyId = new mongoose.Types.ObjectId();
            const babyName = `Baby di ${motherName} #${i}`;
            
            // Generazione asincrona del QR Code
            let qrCodeDataUrl = null;
            try {
                const publicUrl = `${process.env.FRONTEND_URL}/public/reptile/${babyId}`;
                qrCodeDataUrl = await QRCode.toDataURL(publicUrl);
            } catch (qrErr) {
                console.error(`Errore generazione QR Code per baby ${i}:`, qrErr);
                // Non blocchiamo la schiusa se fallisce solo il QR
            }
            
            newReptiles.push({
                _id: babyId, // Assegniamo l'ID generato
                user: userId, 
                name: babyName,
                species: species, 
                sex: 'Unknown', 
                birthDate: hatchDate || new Date(),
                weight: 0,
                originBreeding: breeding._id,
                status: 'active',
                parents: {
                    mother: breeding.female?.name || 'Sconosciuta',
                    father: breeding.male?.name || 'Sconosciuto'
                },
                notes: `Generato automaticamente dalla riproduzione #${breedingId}`,
                qrCodeUrl: qrCodeDataUrl // Assegniamo il QR Code generato
            });
        }

        // 3. Salva tutti i cuccioli nel database in un colpo solo
        const insertedReptiles = await Reptile.insertMany(newReptiles);

        // 4. Salva eventuali modifiche alla riproduzione
        await breeding.save();

        res.status(200).json({
            message: `${numberOfBabies} nuovi esemplari inseriti con successo e pronti nella Dashboard!`,
            reptiles: insertedReptiles
        });
    } catch (error) {
        console.error("Errore nell'automazione della nascita:", error);
        res.status(500).json({ message: "Errore interno del server durante la schiusa." });
    }
};