const BaseTemplate = require('./base-template');
const dedent = require('dedent-js');

class TasksTemplate extends BaseTemplate {
    getExplanatoryMessage() {
        return '';
    }


    generatePrompt(pageRepresentation) {
        let prompt = dedent(`
        Use the following list of button labels on the website to generate a list of simple user tasks.
        Return plain text only, with exactly one task per line.
        Do not use markdown, bullets, numbering, headings, categories, or explanations.
        Do not output generic section titles like "Adding items", "Editing items", or "Deleting items".
        Example tasks: "Add a product", "Send E-mail", "Delete a comment".
        ${pageRepresentation}

        The list of tasks:
        `);

        console.log(prompt);
        return prompt;
    }
}

module.exports = TasksTemplate